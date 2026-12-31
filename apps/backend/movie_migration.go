package main

import (
	"context"
	"database/sql"
	"slices"
)

// Retry unassigned files in packs previously blocked by episode markers.
// Claim the migration and queue the files together, before the matcher starts.
func (s *storage) retryMoviePacks(ctx context.Context) error {
	return s.migrateOnce(ctx, "retry_movie_packs_episode_markers", queueMoviePacks)
}

func queueMoviePacks(ctx context.Context, tx *sql.Tx) (int, error) {
	// Upgrades that skipped 3.5.0 still need its full retry. Otherwise leave
	// unrelated packs alone, especially files cleared in the portal.
	var retriedOptionalYear bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM streammate_migration
		WHERE name='retry_movie_packs_optional_year')`).Scan(&retriedOptionalYear); err != nil {
		return 0, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT hash FROM torrent_file
		WHERE imdb_id IS NULL AND lookup_state=0`)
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

	updated := 0
	for _, hash := range hashes {
		files, err := readFiles(ctx, tx, hash)
		if err != nil {
			return 0, err
		}
		eligible, err := retryableMovieFiles(ctx, tx, hash, files)
		if err != nil {
			return 0, err
		}
		if len(eligible) == 0 || (retriedOptionalYear && !slices.ContainsFunc(files, episodeLikeMovieFile)) {
			continue
		}
		for id, state := range eligible {
			if err := startMovieLookup(ctx, tx, hash, id, state); err != nil {
				return 0, err
			}
			updated++
		}
	}
	return updated, nil
}

func episodeLikeMovieFile(f torrentFile) bool {
	if f.Size < minFileSize || extraVideo.MatchString(f.Path) {
		return false
	}
	_, episodeLike := movieCandidate(f.Path)
	return episodeLike
}

const clearUnconfirmedMovieAssignmentsMarker = "b62696cc_clear_unconfirmed_movie_assignments"

func (s *storage) clearUnconfirmedMovieAssignments(ctx context.Context) error {
	return s.migrateOnce(ctx, clearUnconfirmedMovieAssignmentsMarker, func(ctx context.Context, tx *sql.Tx) (int, error) {
		var cleared int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM torrent_file WHERE lookup_state=2 AND imdb_id IS NOT NULL`).Scan(&cleared); err != nil {
			return 0, err
		}
		// The previous CHECK required an IMDb ID for rows flagged for review.
		if err := rebuildTorrentFiles(tx, `SELECT id,hash,path,size,CASE WHEN lookup_state!=2 THEN imdb_id END,
			lookup_state,season,episode FROM old_torrent_file`); err != nil {
			return 0, err
		}
		return cleared, indexTorrentFiles(tx)
	})
}
