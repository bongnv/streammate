package main

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

type fileReprocessReport struct {
	Assigned    int `json:"assigned"`
	Queued      int `json:"queued"`
	NeedsReview int `json:"needsReview"`
}

func (s *server) reprocessFiles(w http.ResponseWriter, r *http.Request, hash string) error {
	report, err := s.store.reprocessFiles(r.Context(), hash)
	if err != nil {
		return err
	}
	err = s.writeFiles(w, r, hash, &report)
	if report.Queued > 0 && s.torbox != nil {
		s.torbox.matcher.wake()
	}
	return err
}

func (s *storage) reprocessFiles(ctx context.Context, hash string) (fileReprocessReport, error) {
	var report fileReprocessReport
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return report, err
	}
	defer tx.Rollback()
	var target media
	var name string
	var archived bool
	if err := tx.QueryRowContext(ctx, `SELECT imdb_id,name,archived FROM indexed_torrent WHERE hash=?`, hash).
		Scan(&target.ImdbID, &name, &archived); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return report, problem(404, "Torrent not found")
		}
		return report, err
	}
	if archived || target.ImdbID <= 0 {
		return report, problem(409, "Reprocessing requires an active torrent with a parent IMDb ID")
	}
	files, err := readFiles(ctx, tx, hash)
	if err != nil {
		return report, err
	}
	for _, file := range files {
		if file.Lookup == lookupReview {
			report.NeedsReview++
		}
	}
	if report.NeedsReview == 0 {
		return report, nil
	}
	var knownMovie, knownSeries bool
	code := adminImdbCode(target.ImdbID)
	if err := tx.QueryRowContext(ctx, `SELECT
		EXISTS(SELECT 1 FROM tmdb_title WHERE kind=? AND imdb_code=?),
		EXISTS(SELECT 1 FROM tmdb_title WHERE kind=? AND imdb_code=?)`, movie, code, series, code).
		Scan(&knownMovie, &knownSeries); err != nil {
		return report, err
	}
	if knownMovie == knownSeries {
		return report, problem(409, "The parent IMDb ID needs one cached media type (movie or series). No files changed.")
	}
	target.Kind = movie
	if knownSeries {
		target.Kind = series
		// Unlike first indexing, the portal has no requested season to fall back to.
		target.Season = ambiguousSeason
	}
	proposed := make([]torrentFile, len(files))
	for i, f := range files {
		proposed[i] = torrentFile{Path: f.Path, Size: f.Size}
	}
	if err := classifyTorrentInventory(ctx, tx, name, target, proposed); err != nil {
		return report, err
	}
	for i, f := range files {
		if f.Lookup != lookupReview || f.ImdbID != 0 {
			continue
		}
		p := proposed[i]
		switch {
		case p.ImdbID > 0:
			report.Assigned++
		case p.Lookup == lookupPending:
			report.Queued++
		default:
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE torrent_file SET imdb_id=nullif(?,0),season=?,episode=?,lookup_state=?
			WHERE hash=? AND id=? AND imdb_id IS NULL AND lookup_state=?`,
			p.ImdbID, p.Season, p.Episode, p.Lookup, hash, f.ID, lookupReview); err != nil {
			return report, err
		}
		report.NeedsReview--
	}
	return report, tx.Commit()
}
