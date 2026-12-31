package main

import (
	"context"
	"database/sql"
)

// Retry unassigned movie pack files once after relaxing the TMDB title check.
// Claim the migration and queue the files together, before the matcher starts.
func (s *storage) retryMoviePacks(ctx context.Context) error {
	return s.migrateOnce(ctx, "retry_movie_packs_first_tmdb_result", queueMoviePacks)
}

func queueMoviePacks(ctx context.Context, tx *sql.Tx) (int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT hash FROM torrent_file
		WHERE imdb_id IS NULL AND lookup_pending=0`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var hashes []string
	for rows.Next() {
		var hash string
		if err := rows.Scan(&hash); err != nil {
			return 0, err
		}
		hashes = append(hashes, hash)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}

	queued := 0
	for _, hash := range hashes {
		files, err := readFiles(ctx, tx, hash)
		if err != nil {
			return 0, err
		}
		eligible, err := retryableMovieFiles(ctx, tx, hash, files)
		if err != nil {
			return 0, err
		}
		for id := range eligible {
			if err := queueMovieRetry(ctx, tx, hash, id); err != nil {
				return 0, err
			}
			queued++
		}
	}
	return queued, nil
}
