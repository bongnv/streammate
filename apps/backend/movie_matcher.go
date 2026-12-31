package main

import (
	"context"
	"errors"
	"log"
	"net/url"
	"strconv"
	"time"
)

// SQLite is the queue. Signals only wake the worker; pending rows survive a restart.
type movieMatcher struct {
	client tmdbClient
	signal chan struct{}
}

func startMatcher(parent context.Context, client *tmdbClient) (*movieMatcher, func()) {
	ctx, cancel := context.WithCancel(parent)
	m := &movieMatcher{client: *client, signal: make(chan struct{}, 1)}
	m.client.background = true
	done := make(chan struct{})
	go func() { defer close(done); m.run(ctx) }()
	return m, func() { cancel(); <-done }
}

func (m *movieMatcher) wake() {
	if m == nil {
		return
	}
	select {
	case m.signal <- struct{}{}:
	default:
	}
}

func (m *movieMatcher) run(ctx context.Context) {
	backoff := time.Second
	for ctx.Err() == nil {
		err := m.sweep(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			log.Printf("movie file lookup deferred; retry in %s", backoff)
			// A new stream request must not shorten the retry delay.
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			backoff = min(5*time.Minute, backoff*2)
			continue
		}
		backoff = time.Second
		select {
		case <-ctx.Done():
			return
		case <-m.signal:
		}
	}
}

func (m *movieMatcher) sweep(ctx context.Context) error {
	store := m.client.store
	rows, err := store.db.QueryContext(ctx, `SELECT DISTINCT f.hash FROM torrent_file f JOIN indexed_torrent t USING(hash) WHERE f.lookup_state=1 AND t.archived=0`)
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
	if err = rows.Err(); err != nil {
		return err
	}
	var retry error
	for _, hash := range hashes {
		files, err := readFiles(ctx, store.db, hash)
		if err != nil {
			return err
		}
		groups := map[movieKey][]int64{}
		for _, f := range files {
			if f.pending() {
				k := movieFromPath(f.Path)
				groups[k] = append(groups[k], f.ID)
			}
		}
		for key, ids := range groups {
			var active bool
			if err := store.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM torrent_file f JOIN indexed_torrent t USING(hash) WHERE f.hash=? AND f.lookup_state=1 AND t.archived=0)`, hash).Scan(&active); err != nil {
				return err
			}
			if !active {
				break
			}
			id, err := m.client.matchMovie(ctx, key)
			if err != nil {
				var status *upstreamHTTPError
				if errors.As(err, &status) && (status.status == 401 || status.status == 403 || status.status == 429) {
					return err
				}
				if status == nil || status.status != 404 {
					retry = err
					continue
				}
			}
			if err := store.finishLookup(ctx, ids, id); err != nil {
				return err
			}
		}
	}
	return retry
}

func (s *storage) finishLookup(ctx context.Context, ids []int64, imdbID int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// A completed lookup without a match uses the current parent. Resolve it
	// in the same write so a portal edit or archive during the lookup wins.
	for _, id := range ids {
		_, err := tx.ExecContext(ctx, `UPDATE torrent_file AS f
			SET imdb_id=coalesce(nullif(?1,0),t.imdb_id), lookup_state=CASE WHEN ?1=0 THEN 2 ELSE 0 END
			FROM indexed_torrent AS t
			WHERE f.id=? AND f.lookup_state=1 AND f.imdb_id IS NULL
			AND t.hash=f.hash AND t.archived=0 AND t.imdb_id>0`, imdbID, id)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (t *tmdbClient) matchMovie(ctx context.Context, key movieKey) (int64, error) {
	if key.title == "" {
		return 0, nil
	}
	// Keep only TMDB's first result. A filename can include a pack number not in the title.
	var response struct {
		Results [1]struct {
			ID   int64    `json:"id"`
			Date tmdbDate `json:"release_date"`
		} `json:"results"`
	}
	params := url.Values{"query": {key.title}}
	if key.year != 0 {
		params.Set("primary_release_year", strconv.Itoa(key.year))
	}
	if err := t.list(ctx, "/search/movie", params, &response); err != nil {
		return 0, err
	}
	first := response.Results[0]
	if first.ID <= 0 || key.year != 0 && int(first.Date.year().Int64) != key.year {
		return 0, nil
	}
	title, err := t.lookup(ctx, movie, first.ID, false)
	if err != nil {
		return 0, err
	}
	if title.TmdbID != first.ID {
		return 0, nil
	}
	imdbID, _ := adminImdb(title.ImdbCode)
	return imdbID, nil
}
