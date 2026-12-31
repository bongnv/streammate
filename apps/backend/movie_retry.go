package main

import (
	"context"
	"database/sql"
	"slices"
)

// Only retry files the normal pack detector would queue. Use the whole pack
// for detection without changing its saved assignments or pending flags.
func retryableMovieFiles(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, hash string, files []torrentFile) (map[int64]bool, error) {
	if len(files) < 2 {
		return nil, nil
	}
	var unassigned bool
	for _, f := range files {
		if f.Season != nil {
			return nil, nil
		}
		if f.ImdbID == 0 && !f.Pending {
			unassigned = true
		}
	}
	if !unassigned {
		return nil, nil
	}
	// The original request kind isn't stored. Also rule out known series
	// without episode assignments using the local title cache.
	var active bool
	err := q.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM indexed_torrent t
		WHERE t.hash=? AND t.archived=0 AND t.imdb_id>0 AND NOT EXISTS (
			SELECT 1 FROM tmdb_title WHERE kind='series' AND imdb_code=printf('tt%07d', t.imdb_id)))`, hash).Scan(&active)
	if err != nil || !active {
		return nil, err
	}
	candidates := slices.Clone(files)
	classifyFiles(candidates, media{Kind: movie}, movieKey{})
	eligible := make(map[int64]bool)
	for i, f := range files {
		if f.ImdbID == 0 && !f.Pending && candidates[i].Pending {
			eligible[f.ID] = true
		}
	}
	return eligible, nil
}

func queueMovieRetry(ctx context.Context, tx *sql.Tx, hash string, id int64) error {
	result, err := tx.ExecContext(ctx, `UPDATE torrent_file SET lookup_pending=1
		WHERE hash=? AND id=? AND imdb_id IS NULL AND lookup_pending=0`, hash, id)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return problem(409, "File changed. Refresh files and try again.")
	}
	return err
}
