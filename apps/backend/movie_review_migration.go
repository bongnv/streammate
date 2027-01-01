package main

import (
	"context"
	"database/sql"
)

const (
	retryReviewedMoviesMarker      = "3269c79b_retry_reviewed_movies"
	retryAfterTrackPrefixFixMarker = "c205c2ac_retry_reviewed_movies_after_track_prefix_fix"
	retryAfterBracketFixMarker     = "7c06af7c_retry_reviewed_movies_after_title_bracket_fix"
)

func (s *storage) retryReviewedMovies(ctx context.Context) error {
	for _, marker := range []string{retryReviewedMoviesMarker, retryAfterTrackPrefixFixMarker, retryAfterBracketFixMarker} {
		if err := s.migrateOnce(ctx, marker, queueReviewedMovies); err != nil {
			return err
		}
	}
	return nil
}

// Retry review rows with a searchable movie title. A cleared file has no review
// flag, so it remains untouched. The background matcher does all TMDB requests.
func queueReviewedMovies(ctx context.Context, tx *sql.Tx) (int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT f.id,f.path
		FROM torrent_file f JOIN indexed_torrent t USING(hash)
		WHERE f.lookup_state=? AND f.imdb_id IS NULL AND f.size>=?
		AND t.archived=0 AND t.imdb_id>0
		AND NOT EXISTS (SELECT 1 FROM tmdb_title m WHERE m.kind='series' AND m.imdb_code=printf('tt%07d',t.imdb_id))
		AND NOT EXISTS (SELECT 1 FROM torrent_file assigned WHERE assigned.hash=f.hash AND assigned.season IS NOT NULL)
		ORDER BY f.id`, lookupReview, minFileSize)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		var path string
		if err := rows.Scan(&id, &path); err != nil {
			return 0, err
		}
		info := parseTorrentFilePath(path)
		if !info.extra && !info.split && isVideoExtension(info.extension) && movieFileKey(info).title != "" {
			ids = append(ids, id)
		}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, `UPDATE torrent_file SET lookup_state=? WHERE id=?`, lookupPending, id); err != nil {
			return 0, err
		}
	}
	return len(ids), nil
}
