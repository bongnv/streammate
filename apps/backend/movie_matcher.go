package main

import (
	"context"
	"encoding/json"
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
	rows, err := store.db.QueryContext(ctx, `SELECT DISTINCT f.hash FROM torrent_file f JOIN indexed_torrent t USING(hash) WHERE f.lookup_pending=1 AND t.archived=0`)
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
			if f.Pending {
				k := movieFromPath(f.Path)
				groups[k] = append(groups[k], f.ID)
			}
		}
		for key, ids := range groups {
			var active bool
			if err := store.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM torrent_file f JOIN indexed_torrent t USING(hash) WHERE f.hash=? AND f.lookup_pending=1 AND t.archived=0)`, hash).Scan(&active); err != nil {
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
	for _, id := range ids {
		_, err := tx.ExecContext(ctx, `UPDATE torrent_file SET imdb_id=nullif(?,0),lookup_pending=0
			WHERE id=? AND lookup_pending=1 AND imdb_id IS NULL AND EXISTS
			(SELECT 1 FROM indexed_torrent t WHERE t.hash=torrent_file.hash AND t.archived=0)`, imdbID, id)
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

type optionalTitle string

func (title *optionalTitle) UnmarshalJSON(raw []byte) error {
	var value string
	if json.Unmarshal(raw, &value) == nil {
		*title = optionalTitle(value)
	}
	return nil
}

func (t *tmdbClient) matchMovie(ctx context.Context, key movieKey) (int64, error) {
	if key.year == 0 {
		return 0, nil
	}
	var response struct {
		Pages   int `json:"total_pages"`
		Total   int `json:"total_results"`
		Results []struct {
			ID       int64         `json:"id"`
			Title    optionalTitle `json:"title"`
			Original optionalTitle `json:"original_title"`
			Date     tmdbDate      `json:"release_date"`
		} `json:"results"`
	}
	if err := t.list(ctx, "/search/movie", url.Values{"query": {key.title}, "primary_release_year": {strconv.Itoa(key.year)}}, &response); err != nil {
		return 0, err
	}
	if response.Pages != 1 || response.Total != len(response.Results) {
		return 0, nil
	}
	var id int64
	for _, result := range response.Results {
		if int(result.Date.year().Int64) != key.year || (cleanMovieTitle(string(result.Title)) != key.title && cleanMovieTitle(string(result.Original)) != key.title) {
			continue
		}
		if result.ID <= 0 || id != 0 && id != result.ID {
			return 0, nil
		}
		id = result.ID
	}
	if id == 0 {
		return 0, nil
	}
	title, err := t.lookup(ctx, movie, id, false)
	if err != nil {
		return 0, err
	}
	if title.TmdbID != id {
		return 0, nil
	}
	imdbID, _ := adminImdb(title.ImdbCode)
	return imdbID, nil
}
