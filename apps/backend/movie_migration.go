package main

import (
	"context"
	"log"
)

// Retry unassigned movie pack files once after relaxing the TMDB title check.
// Claim the migration and queue the files together, before the matcher starts.
func (s *storage) retryMoviePacks(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `INSERT INTO streammate_migration(name)
		VALUES ('retry_movie_packs_first_tmdb_result') ON CONFLICT(name) DO NOTHING`)
	if err != nil {
		return err
	}
	if claimed, err := result.RowsAffected(); err != nil || claimed == 0 {
		return err
	}

	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT hash FROM torrent_file
		WHERE imdb_id IS NULL AND lookup_pending=0`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var hashes []string
	for rows.Next() {
		var hash string
		if err := rows.Scan(&hash); err != nil {
			return err
		}
		hashes = append(hashes, hash)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	queued := 0
	for _, hash := range hashes {
		files, err := readFiles(ctx, tx, hash)
		if err != nil {
			return err
		}
		eligible, err := retryableMovieFiles(ctx, tx, hash, files)
		if err != nil {
			return err
		}
		for id := range eligible {
			if err := queueMovieRetry(ctx, tx, hash, id); err != nil {
				return err
			}
			queued++
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	log.Printf("Movie pack migration: queued %d files for TMDB retry", queued)
	return nil
}
