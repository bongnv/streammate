package main

import (
	"context"
	"database/sql"
)

func (s *storage) detectNumberedEpisodes(ctx context.Context) error {
	return s.migrateOnce(ctx, "detect_numbered_episodes", backfillEpisodes)
}

func backfillEpisodes(ctx context.Context, tx *sql.Tx) (int, error) {
	// Don't infer the media type from a numbered filename: movie collections
	// use the same convention. Require local evidence for the parent series.
	rows, err := tx.QueryContext(ctx, `SELECT t.hash, t.imdb_id, t.name FROM indexed_torrent t
		WHERE t.archived=0 AND t.imdb_id>0
		AND EXISTS (SELECT 1 FROM torrent_file f WHERE f.hash=t.hash AND f.imdb_id IS NULL AND f.lookup_state=0)
		AND (EXISTS (SELECT 1 FROM torrent_file f WHERE f.hash=t.hash AND f.imdb_id=t.imdb_id AND f.season IS NOT NULL)
			OR EXISTS (SELECT 1 FROM tmdb_title WHERE kind='series' AND imdb_code=printf('tt%07d', t.imdb_id)))`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var torrents []indexedTorrent
	for rows.Next() {
		var t indexedTorrent
		if err := rows.Scan(&t.Hash, &t.ImdbID, &t.Name); err != nil {
			return 0, err
		}
		torrents = append(torrents, t)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	updated := 0
	for _, t := range torrents {
		files, err := readFiles(ctx, tx, t.Hash)
		if err != nil {
			return 0, err
		}
		target := media{Kind: series, ImdbID: t.ImdbID, Season: chooseSeason(parseTorrentName(t.Name).season, 1)}
		classifyFiles(files, target, movieKey{})
		for _, f := range files {
			if f.Season == nil || f.pending() {
				continue
			}
			result, err := tx.ExecContext(ctx, `UPDATE torrent_file SET imdb_id=?,season=?,episode=?
				WHERE id=? AND imdb_id IS NULL AND lookup_state=0`, t.ImdbID, f.Season, f.Episode, f.ID)
			if err != nil {
				return 0, err
			}
			n, err := result.RowsAffected()
			if err != nil {
				return 0, err
			}
			updated += int(n)
		}
	}
	return updated, nil
}

const assignReviewedSeriesEpisodesMarker = "b0ad90d5_assign_reviewed_series_episodes"

func (s *storage) assignReviewedSeriesEpisodes(ctx context.Context) error {
	return s.migrateOnce(ctx, assignReviewedSeriesEpisodesMarker, backfillReviewedSeriesEpisodes)
}

func backfillReviewedSeriesEpisodes(ctx context.Context, tx *sql.Tx) (int, error) {
	// An episode tag identifies the episode, not the parent media type.
	// Require an exact cached series match and skip conflicting movie records.
	rows, err := tx.QueryContext(ctx, `SELECT f.id,t.imdb_id,f.path
		FROM torrent_file f JOIN indexed_torrent t USING(hash)
		WHERE f.imdb_id IS NULL AND f.lookup_state=? AND f.size BETWEEN ? AND ?
		AND t.archived=0 AND t.imdb_id>0
		AND EXISTS (SELECT 1 FROM tmdb_title m WHERE m.kind=? AND m.imdb_code=printf('tt%07d',t.imdb_id))
		AND NOT EXISTS (SELECT 1 FROM tmdb_title m WHERE m.kind=? AND m.imdb_code=printf('tt%07d',t.imdb_id))
		ORDER BY f.id`, lookupReview, minFileSize, maxFileSize, series, movie)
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
		tag := info.episode
		// Use only an explicit pair in the filename, never a folder or track number.
		if !tag.present || !tag.season.present || !isVideoExtension(info.extension) ||
			info.extra || info.split || info.multipleEpisodes || info.trackRange || info.conflictingSeason {
			continue
		}
		a.season, a.episode = tag.season.value, tag.number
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
