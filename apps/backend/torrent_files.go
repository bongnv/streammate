package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"strings"
)

type torrentFile struct {
	ID              int64
	Path            string
	Size            int64
	ImdbID          int64
	Season, Episode *int
	Pending         bool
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
	rows, err := q.QueryContext(ctx, `SELECT id,path,size,coalesce(imdb_id,0),season,episode,lookup_pending FROM torrent_file WHERE hash=? ORDER BY id`, hash)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var files []torrentFile
	for rows.Next() {
		var f torrentFile
		if err := rows.Scan(&f.ID, &f.Path, &f.Size, &f.ImdbID, &f.Season, &f.Episode, &f.Pending); err != nil {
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

// Inspect a hash at most once. Recheck ownership inside the transaction after the network call.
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
	files, err := readFiles(ctx, tx, hash)
	if err != nil || len(files) > 0 || owner != target.ImdbID || owner <= 0 {
		return files, err
	}
	for _, file := range cached {
		if videoExtension.MatchString(file.Name) {
			files = append(files, torrentFile{Path: file.Name, Size: file.Size})
		}
	}
	if len(files) == 0 {
		return nil, nil
	}
	var parent movieKey
	if target.Kind == movie && len(files) > 1 {
		var title string
		var year sql.NullInt64
		err = tx.QueryRowContext(ctx, `SELECT title,first_year FROM tmdb_title WHERE kind='movie' AND imdb_code=? ORDER BY checked_at DESC LIMIT 1`, fmt.Sprintf("tt%07d", owner)).Scan(&title, &year)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		parent = movieKey{cleanMovieTitle(title), int(year.Int64)}
		if parent.title == "" || parent.year == 0 {
			parent = movieFromPath(name)
		}
	}
	classifyFiles(files, target, parent)
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode,lookup_pending) VALUES(?,?,?,nullif(?,0),?,?,?)`)
	if err != nil {
		return nil, err
	}
	defer stmt.Close()
	pending, mapped := 0, 0
	for i := range files {
		f := &files[i]
		result, err := stmt.ExecContext(ctx, hash, f.Path, f.Size, f.ImdbID, f.Season, f.Episode, f.Pending)
		if err != nil {
			return nil, err
		}
		f.ID, err = result.LastInsertId()
		if err != nil {
			return nil, err
		}
		if f.Pending {
			pending++
		}
		if f.ImdbID != 0 {
			mapped++
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	log.Printf("inspected torrent: mapped=%d pending=%d unassigned=%d", mapped, pending, len(files)-mapped-pending)
	return files, nil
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
		AND hash IN (SELECT hash FROM torrent_file WHERE lookup_pending=1)
	)`, id).Scan(&pending)
	return pending, err
}
