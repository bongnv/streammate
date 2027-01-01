package main

import (
	"context"
	"errors"

	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

func TestMatcherResumesAndRespectsPortal(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	input := []cachedFile{{1, "One.2001.mkv", minFileSize}, {2, "One.2001.1080p.mkv", minFileSize}, {3, "Two.2002.mkv", minFileSize}}
	if _, err := store.inventory(ctx, testHash, media{Kind: movie, ImdbID: 1234}, input); err != nil {
		t.Fatal(err)
	}
	calls := 0
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		calls++
		if r.URL.Path == "/3/movie/10" {
			return 200, `{"id":10,"title":"One","imdb_id":"tt0001234","release_date":"2001-01-01"}`
		}
		if r.URL.Path == "/3/movie/11" {
			return 200, `{"id":11,"title":"Two","imdb_id":"tt0005678","release_date":"2002-02-01"}`
		}
		if r.URL.Path != "/3/search/movie" {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		if r.URL.Query().Get("query") == "one" {
			if r.URL.Query().Get("primary_release_year") != "2001" {
				t.Error("missing year")
			}
			// Editing while a network request is outstanding must neither block nor be overwritten.
			if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{2}}); err != nil {
				t.Error(err)
			}
			return 200, `{"total_pages":1,"total_results":1,"results":[{"id":10,"title":"Uno","original_title":"One","release_date":"2001-01-01"}]}`
		}
		return 200, `{"total_pages":1,"total_results":2,"results":[{"id":11,"title":"Two","release_date":"2002-02-01"},{"id":12,"title":"Two","release_date":"2002-01-01"}]}`
	}), store, "token")
	_, stop := startMatcher(ctx, client)
	defer stop()
	deadline := time.Now().Add(5 * time.Second)
	for {
		pending, err := store.pendingForTitle(ctx, 1234)
		if err != nil || time.Now().After(deadline) {
			t.Fatal("worker failed", err)
		}
		if !pending {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	files, err := readFiles(ctx, store.db, testHash)
	if err != nil || files[0].ImdbID != 1234 || files[1].ImdbID != 0 || files[2].ImdbID != 5678 {
		t.Fatal(files, err)
	}
	if err := (&movieMatcher{client: *client}).sweep(ctx); err != nil {
		t.Fatal(err)
	}
	if calls != 4 {
		t.Fatalf("expected 2 searches and 2 details, got %d", calls)
	}
}

func TestMatchMovieUsesFirstResult(t *testing.T) {
	key := movieFileKey(parseTorrentFilePath("The Hobbit (Extended Edition)/1. The Hobbit An Unexpected Journey (2012).mkv"))
	for _, tc := range []struct {
		name, results string
		want          int64
	}{
		{"numbered title", `{"total_pages":1,"total_results":1,"results":[{"id":49051,"title":"The Hobbit: An Unexpected Journey","release_date":"2012-12-12"}]}`, 903624},
		{"first of many", `{"total_pages":2,"total_results":21,"results":[{"id":49051,"release_date":"2012-12-12"},{"id":99,"release_date":"2012-01-01"}]}`, 903624},
		{"empty", `{"results":[]}`, 0},
		{"wrong year", `{"results":[{"id":49051,"release_date":"2013-12-12"}]}`, 0},
		{"missing id", `{"results":[{"release_date":"2012-12-12"}]}`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
				if r.URL.Path == "/3/search/movie" {
					return 200, tc.results
				}
				if tc.want == 0 || r.URL.Path != "/3/movie/49051" {
					t.Errorf("unexpected lookup: %s", r.URL.Path)
				}
				return 200, `{"id":49051,"imdb_id":"tt0903624","release_date":"2012-12-12"}`
			}), testStore(t, ":memory:"), "test")
			got, err := client.matchMovie(t.Context(), key)
			if err != nil || got != tc.want {
				t.Fatalf("got %d, %v; want %d", got, err, tc.want)
			}
		})
	}
}

func TestTMDBSharedPacing(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		start := time.Now()
		var times []time.Duration
		u := &upstream{http: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			times = append(times, time.Since(start))
			if len(times) == 3 {
				res := httptestResult(429, `{}`)
				res.Header.Set("Retry-After", "3")
				return res, nil
			}
			return httptestResult(200, `{}`), nil
		})}}
		client := newTMDBClient(u, nil, "key")
		background := *client
		background.background = true
		call := func(c *tmdbClient) error { return c.list(ctx, "/search/movie", nil, &struct{}{}) }
		if call(&background) != nil || call(client) != nil || call(&background) == nil {
			t.Fatal("expected rate limit")
		}
		cancelled, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		if client.list(cancelled, "/search/movie", nil, &struct{}{}) == nil {
			t.Error("ignored cancellation")
		}
		if call(client) != nil || call(&background) != nil {
			t.Error("did not resume")
		}
		want := []time.Duration{0, 50 * time.Millisecond, 500 * time.Millisecond, 3500 * time.Millisecond, 3550 * time.Millisecond}
		if len(times) != len(want) {
			t.Fatal(times)
		}
		for i, v := range want {
			if times[i] != v {
				t.Fatal(times)
			}
		}
		if parseRetryAfter("bad", start) != start.Add(time.Minute) || !parseRetryAfter(start.Add(time.Hour).UTC().Format(http.TimeFormat), start).Equal(start.Add(time.Hour)) {
			t.Fatal("Retry-After")
		}
	})
}

func TestRetryAndArchiveDuringLookup(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	files, err := store.inventory(ctx, testHash, media{Kind: movie, ImdbID: 1234}, []cachedFile{{1, "One.2001.mkv", minFileSize}, {2, "Two.2002.mkv", minFileSize}})
	if err != nil {
		t.Fatal(err)
	}
	if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{files[1].ID}, imdbID: 8888}); err != nil {
		t.Fatal(err)
	}
	calls := 0
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		calls++
		if calls == 1 {
			return 503, `{}`
		}
		if r.URL.Path == "/3/movie/10" {
			return 200, `{"id":10,"imdb_id":"tt0005678","title":"One","release_date":"2001-01-01"}`
		}
		return 200, `{"total_pages":1,"total_results":1,"results":[{"id":10,"title":"One","release_date":"2001-01-01"}]}`
	}), store, "key")
	m := movieMatcher{client: *client}
	if err := m.sweep(ctx); err == nil {
		t.Fatal("expected retry")
	}
	if _, err := store.archiveTorrent(ctx, testHash); err != nil {
		t.Fatal(err)
	}
	if err := store.finishLookup(ctx, []int64{files[0].ID, files[1].ID}, 9999); err != nil {
		t.Fatal(err)
	}
	if err := m.sweep(ctx); err != nil || calls != 1 {
		t.Fatal(calls, err)
	}
	if _, err := store.restoreTorrent(ctx, testHash, 0); err != nil {
		t.Fatal(err)
	}
	if err := m.sweep(ctx); err != nil {
		t.Fatal(err)
	}
	rows, err := store.listTorrents(ctx, 5678, false)
	if err != nil || len(rows) != 1 || rows[0].Hash != testHash {
		t.Fatal(rows, err)
	}
	rows, err = store.listTorrents(ctx, 8888, true)
	if err != nil || len(rows) != 1 || calls != 3 {
		t.Fatal(rows, err, calls)
	}
}

func TestUnmatchedMoviesNeedReviewWithoutUsingParent(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	parent := media{Kind: movie, ImdbID: 1234}
	files, err := store.inventory(ctx, testHash, parent, []cachedFile{
		{1, "One.2001.mkv", minFileSize}, {2, "One.2001.1080p.mkv", minFileSize},
		{3, "Two.2002.mkv", minFileSize}, {4, "Extras/Trailer.mkv", minFileSize},
	})
	if err != nil || len(files) != 4 || !files[0].pending() || files[0].matches(parent) {
		t.Fatal(files, err)
	}
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		if r.URL.Query().Get("query") == "two" {
			return 503, `{}`
		}
		// The parent changed and a file was cleared while TMDB was responding.
		if _, err := store.db.Exec(`UPDATE indexed_torrent SET imdb_id=5678 WHERE hash=?`, testHash); err != nil {
			t.Error(err)
		}
		if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{files[1].ID}}); err != nil {
			t.Error(err)
		}
		return 200, `{"results":[]}`
	}), store, "key")
	if err := (&movieMatcher{client: *client}).sweep(ctx); err == nil {
		t.Fatal("expected retry for transient error")
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 4 || files[0].ImdbID != 0 || files[0].Lookup != lookupReview ||
		files[1].ImdbID != 0 || files[1].pending() || files[2].ImdbID != 0 || !files[2].pending() ||
		files[3].ImdbID != 0 || files[3].pending() {
		t.Fatal(files, err)
	}
	parent.ImdbID = 5678
	if _, err := store.playbackFile(ctx, testHash, files[0].ID, parent); !errors.Is(err, errNoAssignment) {
		t.Fatalf("unmatched file is playable as the parent: %v", err)
	}
}
