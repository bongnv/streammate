package main

import (
	"context"
	"database/sql"
)

const assignWordedEpisodesMarker = "c7b81fc2_assign_worded_episodes"

func (s *storage) assignWordedEpisodes(ctx context.Context) error {
	return s.migrateOnce(ctx, assignWordedEpisodesMarker, backfillWordedEpisodes)
}

func backfillWordedEpisodes(ctx context.Context, tx *sql.Tx) (int, error) {
	// The path supplies season and episode, not the series ID. Require local evidence
	// for the parent and skip conflicting movie metadata even if a sibling is assigned.
	rows, err := tx.QueryContext(ctx, `SELECT f.id,t.imdb_id,f.path
		FROM torrent_file f JOIN indexed_torrent t USING(hash)
		WHERE f.imdb_id IS NULL AND f.season IS NULL AND f.episode IS NULL
		AND f.lookup_state IN (?,?) AND f.size BETWEEN ? AND ?
		AND t.archived=0 AND t.imdb_id>0
		AND (EXISTS (SELECT 1 FROM tmdb_title m WHERE m.kind=? AND m.imdb_code=printf('tt%07d',t.imdb_id))
			OR EXISTS (SELECT 1 FROM torrent_file assigned WHERE assigned.hash=t.hash AND assigned.imdb_id=t.imdb_id
				AND assigned.season IS NOT NULL AND assigned.episode IS NOT NULL))
		AND NOT EXISTS (SELECT 1 FROM tmdb_title m WHERE m.kind=? AND m.imdb_code=printf('tt%07d',t.imdb_id))
		ORDER BY f.id`, lookupNone, lookupReview, minFileSize, maxFileSize, series, movie)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	type assignment struct {
		id, imdbID      int64
		season, episode int
	}
	var assignments []assignment
	for rows.Next() {
		var a assignment
		var path string
		if err := rows.Scan(&a.id, &a.imdbID, &path); err != nil {
			return 0, err
		}
		info := parseTorrentFilePath(path)
		if !info.wordedEpisodePath || !info.season.present || info.season.value == ambiguousSeason || !info.episode.present ||
			!isVideoExtension(info.extension) || info.extra || info.split || info.multipleEpisodes || info.trackRange || info.conflictingSeason {
			continue
		}
		a.season, a.episode = info.season.value, info.episode.number
		assignments = append(assignments, a)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, a := range assignments {
		if _, err := tx.ExecContext(ctx, `UPDATE torrent_file SET imdb_id=?,season=?,episode=?,lookup_state=?
			WHERE id=?`, a.imdbID, a.season, a.episode, lookupNone, a.id); err != nil {
			return 0, err
		}
	}
	return len(assignments), nil
}
