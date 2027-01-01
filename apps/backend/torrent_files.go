package main

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"path"
	"slices"
	"strings"
)

// These values are persisted in torrent_file.lookup_state.
type lookupState uint8

const (
	lookupNone    lookupState = 0
	lookupPending lookupState = 1
	lookupReview  lookupState = 2
)

func (f torrentFile) pending() bool { return f.Lookup == lookupPending }

type torrentFile struct {
	ID              int64
	Path            string
	Size            int64
	ImdbID          int64
	Season, Episode *int
	Lookup          lookupState
}

func (f torrentFile) matches(target media) bool {
	if f.ImdbID == 0 || f.ImdbID != target.ImdbID || f.Size < minFileSize || f.Size > maxFileSize {
		return false
	}
	if f.Season == nil {
		return target.Kind == movie
	}
	return target.Kind == series && *f.Season == target.Season && *f.Episode == target.Episode
}

type fileReader interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func readFiles(ctx context.Context, q fileReader, hash string) ([]torrentFile, error) {
	rows, err := q.QueryContext(ctx, `SELECT id,path,size,coalesce(imdb_id,0),season,episode,lookup_state FROM torrent_file WHERE hash=? ORDER BY id`, hash)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var files []torrentFile
	for rows.Next() {
		var f torrentFile
		if err := rows.Scan(&f.ID, &f.Path, &f.Size, &f.ImdbID, &f.Season, &f.Episode, &f.Lookup); err != nil {
			return nil, err
		}
		files = append(files, f)
	}
	return files, rows.Err()
}

// TorBox IDs are local to a response. Only the path and byte count within the hash identify a file.
type fileKey struct {
	path string
	size int64
}

func (f torrentFile) key() fileKey { return fileKey{f.Path, f.Size} }

func identifyFiles(files []cachedFile, account bool) map[fileKey]cachedFile {
	found := map[fileKey]cachedFile{}
	ids := map[int64]bool{}
	for _, file := range files {
		key := fileKey{file.Name, file.Size}
		if strings.TrimSpace(file.Name) == "" || key.size <= 0 || file.Size >= 1<<53 || account && (file.ID < 0 || ids[file.ID]) {
			return nil
		}
		if _, duplicate := found[key]; duplicate {
			return nil
		}
		ids[file.ID] = true
		found[key] = file
	}
	return found
}

// Return a fresh list for detection, or nil when there are no new videos.
func expandedInventory(saved []torrentFile, cached []cachedFile) []torrentFile {
	known := make(map[fileKey]bool, len(saved))
	for _, f := range saved {
		known[f.key()] = true
	}
	var files []torrentFile
	for _, f := range cached {
		if known[fileKey{f.Name, f.Size}] || !isVideoExtension(path.Ext(f.Name)) {
			continue
		}
		if files == nil {
			files = make([]torrentFile, len(saved), len(saved)+len(cached))
			for i, old := range saved {
				files[i] = torrentFile{Path: old.Path, Size: old.Size}
			}
		}
		files = append(files, torrentFile{Path: f.Name, Size: f.Size})
	}
	return files
}

// TorBox may cache only part of a torrent. Keep every video seen so far and
// classify the combined inventory only when a new video appears.
func (s *storage) inventory(ctx context.Context, hash string, target media, cached []cachedFile) ([]torrentFile, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var owner int64
	var name string
	err = tx.QueryRowContext(ctx, `SELECT imdb_id,name FROM indexed_torrent WHERE hash=? AND archived=0`, hash).Scan(&owner, &name)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	saved, err := readFiles(ctx, tx, hash)
	if err != nil || owner <= 0 {
		return saved, err
	}
	// A secondary title can reveal new files, but is not their default owner.
	if owner != target.ImdbID && !slices.ContainsFunc(saved, func(f torrentFile) bool { return f.matches(target) }) {
		return saved, nil
	}
	files := expandedInventory(saved, cached)
	if files == nil {
		return saved, nil
	}
	target.ImdbID = owner
	if err := classifyTorrentInventory(ctx, tx, name, target, files); err != nil {
		return nil, err
	}
	// Saved IDs and assignments win. Only movie packs retry older files as the inventory grows.
	for i, f := range saved {
		if target.Kind == movie && f.ImdbID == 0 && f.Lookup == lookupNone && files[i].Lookup != lookupNone {
			if err := startMovieLookup(ctx, tx, hash, f.ID, files[i].Lookup); err != nil {
				return nil, err
			}
			f.Lookup, f.ImdbID = files[i].Lookup, files[i].ImdbID
		}
		files[i] = f
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode,lookup_state) VALUES(?,?,?,nullif(?,0),?,?,?)`)
	if err != nil {
		return nil, err
	}
	defer stmt.Close()
	pending, mapped := 0, 0
	for i := len(saved); i < len(files); i++ {
		f := &files[i]
		result, err := stmt.ExecContext(ctx, hash, f.Path, f.Size, f.ImdbID, f.Season, f.Episode, f.Lookup)
		if err != nil {
			return nil, err
		}
		f.ID, err = result.LastInsertId()
		if err != nil {
			return nil, err
		}
		if f.pending() {
			pending++
		}
		if f.ImdbID != 0 {
			mapped++
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	log.Printf("new torrent videos: mapped=%d pending=%d unassigned=%d", mapped, pending, len(files)-len(saved)-mapped-pending)
	return files, nil
}

func classifyTorrentInventory(ctx context.Context, tx *sql.Tx, name string, target media, files []torrentFile) error {
	parsedName := parseTorrentName(name)
	var parent movieKey
	if target.Kind == movie && len(files) > 1 {
		var title string
		var year sql.NullInt64
		err := tx.QueryRowContext(ctx, `SELECT title,first_year FROM tmdb_title WHERE kind='movie' AND imdb_code=? ORDER BY checked_at DESC LIMIT 1`, adminImdbCode(target.ImdbID)).Scan(&title, &year)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		parent = movieKey{cleanMovieTitle(title), int(year.Int64)}
		if parent.title == "" || parent.year == 0 {
			parent = movieTorrentKey(parsedName)
		}
	}
	if target.Kind == series {
		target.Season = chooseSeason(parsedName.season, target.Season)
	}
	classifyFiles(files, target, parent)
	return nil
}

func (m media) episodePair() (*int, *int) {
	if m.Kind != series {
		return nil, nil
	}
	return &m.Season, &m.Episode
}

func (s *storage) stillAssigned(ctx context.Context, hash string, id int64, target media) (bool, error) {
	season, episode := target.episodePair()
	var ok bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM torrent_file f JOIN indexed_torrent t USING(hash)
		WHERE f.id=? AND f.hash=? AND f.imdb_id=? AND f.season IS ? AND f.episode IS ? AND t.archived=0
	)`, id, hash, target.ImdbID, season, episode).Scan(&ok)
	return ok, err
}

var errNoAssignment = errors.New("no matching torrent file")

// Legacy links lack a file ID. Accept only an unambiguous assignment under the original owner.
func (s *storage) playbackFile(ctx context.Context, hash string, id int64, target media) (torrentFile, error) {
	parent, err := s.findTorrent(ctx, hash)
	if err != nil {
		return torrentFile{}, err
	}
	if parent.Archived {
		return torrentFile{}, errNoAssignment
	}
	files, err := readFiles(ctx, s.db, hash)
	if err != nil {
		return torrentFile{}, err
	}
	if id == 0 {
		target.ImdbID = parent.ImdbID
		if target.Kind == movie && len(files) != 1 {
			return torrentFile{}, errNoAssignment
		}
	}
	var selected torrentFile
	for _, f := range files {
		if (id == 0 || id == f.ID) && f.matches(target) {
			if selected.ID != 0 {
				return torrentFile{}, errNoAssignment
			}
			selected = f
		}
	}
	if selected.ID == 0 {
		return torrentFile{}, errNoAssignment
	}
	return selected, nil
}

// Pending work matters even when a hash falls outside this request's cache probe budget.
func (s *storage) pendingForTitle(ctx context.Context, id int64) (bool, error) {
	var pending bool
	err := s.db.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM indexed_torrent WHERE archived=0 AND `+relatedTitle+`
		AND hash IN (SELECT hash FROM torrent_file WHERE lookup_state=1)
	)`, id).Scan(&pending)
	return pending, err
}
