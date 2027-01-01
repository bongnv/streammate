package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
)

type fileDTO struct {
	ID          int64   `json:"id"`
	Path        string  `json:"path"`
	Size        int64   `json:"size"`
	ImdbCode    *string `json:"imdbCode"`
	Season      *int    `json:"season"`
	Episode     *int    `json:"episode"`
	Pending     bool    `json:"lookupPending"`
	Fallback    bool    `json:"fallback"` // Legacy field name for the review flag.
	Unsupported bool    `json:"unsupported"`
	CanRetry    bool    `json:"canRetry"`
}

func relatedDTO(t indexedTorrent, files []torrentFile) torrentDTO {
	dto := toDTO(t)
	seen := map[int64]bool{}
	for _, f := range files {
		if f.Lookup == lookupReview {
			dto.FallbackCount++
		}
		if f.ImdbID > 0 && !seen[f.ImdbID] {
			dto.Related = append(dto.Related, fmt.Sprintf("tt%07d", f.ImdbID))
			seen[f.ImdbID] = true
		}
	}
	return dto
}

func (s *server) writeTorrent(w http.ResponseWriter, r *http.Request, status int, t indexedTorrent) error {
	files, err := readFiles(r.Context(), s.store.db, t.Hash)
	if err != nil {
		return err
	}
	writeJSON(w, status, relatedDTO(t, files))
	return nil
}

func (s *server) files(w http.ResponseWriter, r *http.Request, hash string) error {
	return s.writeFiles(w, r, hash, nil)
}

func (s *server) writeFiles(w http.ResponseWriter, r *http.Request, hash string, report *fileReprocessReport) error {
	t, err := s.store.findTorrent(r.Context(), hash)
	if err != nil {
		return err
	}
	files, err := readFiles(r.Context(), s.store.db, hash)
	if err != nil {
		return err
	}
	eligible, err := retryableMovieFiles(r.Context(), s.store.db, hash, files)
	if err != nil {
		return err
	}
	out := make([]fileDTO, 0, len(files))
	for _, f := range files {
		dto := fileDTO{
			ID: f.ID, Path: f.Path, Size: f.Size, Season: f.Season, Episode: f.Episode,
			Pending: f.pending(), Fallback: f.Lookup == lookupReview,
			Unsupported: parseTorrentFilePath(f.Path).multipleEpisodes, CanRetry: eligible[f.ID] == lookupPending,
		}
		if f.ImdbID > 0 {
			code := fmt.Sprintf("tt%07d", f.ImdbID)
			dto.ImdbCode = &code
		}
		out = append(out, dto)
	}
	writeJSON(w, 200, struct {
		Files   []fileDTO            `json:"files"`
		Torrent torrentDTO           `json:"torrent"`
		Report  *fileReprocessReport `json:"report,omitempty"`
	}{out, relatedDTO(t, files), report})
	return nil
}

type fileEdit struct {
	ids             []int64
	parent          bool
	retry           bool
	confirm         bool
	imdbID          int64
	season, episode *int64
}

func parseFileEdit(payload any) (fileEdit, error) {
	var edit fileEdit
	invalid := problem(400, "Expected file IDs and one action: assign, clear, apply parent, confirm or retry matching")
	input, ok := payload.(map[string]any)
	if !ok {
		return edit, invalid
	}
	ids, ok := input["ids"].([]any)
	if !ok || len(ids) == 0 {
		return edit, invalid
	}
	seen := map[int64]bool{}
	for _, raw := range ids {
		v, _ := raw.(json.Number)
		id, err := v.Int64()
		if err != nil || id <= 0 || seen[id] {
			return edit, invalid
		}
		seen[id] = true
		edit.ids = append(edit.ids, id)
	}
	if input["confirmFallback"] == true && len(input) == 2 && len(ids) == 1 {
		edit.confirm = true
		return edit, nil
	}
	if input["retryMatching"] == true && len(input) == 2 {
		edit.retry = true
		return edit, nil
	}
	if input["applyParent"] == true && len(input) == 2 {
		edit.parent = true
		return edit, nil
	}
	for key := range input {
		if key != "ids" && key != "imdbCode" && key != "season" && key != "episode" {
			return edit, invalid
		}
	}
	code, ok := input["imdbCode"]
	if !ok || len(ids) != 1 {
		return edit, invalid
	}
	if code != nil {
		id, err := adminImdb(code)
		if err != nil || id == 0 {
			return edit, invalid
		}
		edit.imdbID = id
	}
	if input["season"] != nil || input["episode"] != nil {
		season, _ := input["season"].(json.Number)
		episode, _ := input["episode"].(json.Number)
		a, errA := season.Int64()
		b, errB := episode.Int64()
		if edit.imdbID == 0 || errA != nil || errB != nil || a < 0 || b < 0 || a > 9007199254740991 || b > 9007199254740991 {
			return edit, invalid
		}
		edit.season, edit.episode = &a, &b
	}
	return edit, nil
}

func (s *storage) editFiles(ctx context.Context, hash string, edit fileEdit) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	files, err := readFiles(ctx, tx, hash)
	if err != nil {
		return err
	}
	available := map[int64]torrentFile{}
	for _, file := range files {
		available[file.ID] = file
	}
	var eligible map[int64]lookupState
	if edit.retry {
		eligible, err = retryableMovieFiles(ctx, tx, hash, files)
		if err != nil {
			return err
		}
	}
	if edit.parent {
		if err = tx.QueryRowContext(ctx, "SELECT imdb_id FROM indexed_torrent WHERE hash=?", hash).Scan(&edit.imdbID); err != nil {
			return err
		}
		if edit.imdbID == 0 {
			return problem(400, "The torrent has no IMDb code")
		}
	}
	for _, id := range edit.ids {
		f, ok := available[id]
		if !ok {
			return problem(404, "File not found in this torrent")
		}
		if parseTorrentFilePath(f.Path).multipleEpisodes {
			return problem(400, "Files containing multiple episodes cannot be assigned")
		}
		switch {
		case edit.confirm:
			// Older portal clients may still have the former proposed assignment open.
			return problem(409, "Assignment changed. Refresh files and assign an IMDb code explicitly.")
		case edit.retry:
			if eligible[id] != lookupPending {
				return problem(409, "Select only unassigned movie pack files eligible for retry. Refresh files and try again.")
			}
			err = startMovieLookup(ctx, tx, hash, id, lookupPending)
		case edit.parent:
			_, err = tx.ExecContext(ctx, `UPDATE torrent_file SET imdb_id=?,lookup_state=0 WHERE hash=? AND id=?`, edit.imdbID, hash, id)
		default:
			_, err = tx.ExecContext(ctx, `UPDATE torrent_file SET imdb_id=nullif(?,0),season=?,episode=?,lookup_state=0 WHERE hash=? AND id=?`, edit.imdbID, edit.season, edit.episode, hash, id)
		}
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *server) editFiles(w http.ResponseWriter, r *http.Request, hash string) error {
	payload, err := readPayload(w, r)
	if err != nil {
		return err
	}
	edit, err := parseFileEdit(payload)
	if err != nil {
		return err
	}
	if _, err = s.store.findTorrent(r.Context(), hash); err != nil {
		return err
	}
	if err = s.store.editFiles(r.Context(), hash, edit); err != nil {
		return err
	}
	if edit.retry && s.torbox != nil {
		s.torbox.matcher.wake()
	}
	return s.files(w, r, hash)
}
