package main

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestIndexerCoalescesFirstLoadAndRefreshesStaleData(t *testing.T) {
	store := testStore(t, ":memory:")
	started := make(chan struct{}, 3)
	release := make(chan struct{}, 3)
	var calls atomic.Int32
	source := provider{"fixture", func(ctx context.Context, _ media, _ searchScope) ([]torrent, error) {
		call := calls.Add(1)
		started <- struct{}{}
		select {
		case <-release:
			hash, name := testHash, "Example 2025 1080p"
			if call > 1 {
				hash, name = strings.Repeat("e", 40), "Example 2025 2160p"
			}
			return []torrent{{hash, name, minFileSize, 5}}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}}
	var providers [4][]provider
	providers[3] = []provider{source}
	index := newIndexer(t.Context(), store, providers)
	t.Cleanup(index.close)
	target := media{Kind: movie, ImdbID: 1234, ImdbCode: "tt0001234"}
	type result struct {
		items []candidate
		fresh bool
		err   error
	}
	first := make(chan result, 1)
	go func() {
		items, fresh, err := index.candidates(t.Context(), target)
		first <- result{items, fresh, err}
	}()
	await(t, started)
	shared := index.enqueue("1234", target, wholeTitle)
	release <- struct{}{}
	firstResult := await(t, first)
	await(t, shared.done)
	if got := calls.Load(); got != 1 || firstResult.err != nil || firstResult.fresh || len(firstResult.items) != 1 {
		t.Fatalf("first search = %+v, provider calls = %d", firstResult, got)
	}

	items, fresh, err := index.candidates(t.Context(), target)
	if err != nil || !fresh || len(items) != 1 || items[0].Hash != testHash {
		t.Fatalf("fresh search = %v, %v, %v", items, fresh, err)
	}
	_, err = store.db.Exec("UPDATE indexed_imdb SET last_indexed_at = ? WHERE index_key = '1234'", time.Now().Add(-48*time.Hour).UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	items, fresh, err = index.candidates(t.Context(), target)
	if err != nil || fresh || len(items) != 1 || items[0].Hash != testHash {
		t.Fatalf("stale search = %v, %v, %v", items, fresh, err)
	}
	await(t, started)
	refresh := index.enqueue("1234", target, wholeTitle)
	release <- struct{}{}
	await(t, refresh.done)
	items, fresh, err = index.candidates(t.Context(), target)
	if err != nil || !fresh || len(items) != 2 || calls.Load() != 2 {
		t.Fatalf("refreshed search = %v, %v, %v (calls: %d)", items, fresh, err, calls.Load())
	}
}

func TestIndexWritesPreserveExistingOwnership(t *testing.T) {
	store := testStore(t, ":memory:")
	ctx := t.Context()
	now := time.Now()
	archived, other, own := strings.Repeat("a", 40), strings.Repeat("b", 40), strings.Repeat("c", 40)
	for hash, imdbID := range map[string]int64{archived: 0, other: 1000, own: 1234} {
		_, err := store.createTorrent(ctx, indexedTorrent{
			torrent: torrent{hash, "Original", 700000000, 2},
			ImdbID:  imdbID, UpdatedAt: now.Add(-100 * 24 * time.Hour).UnixMilli(),
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := store.markCached(ctx, []string{own}); err != nil {
		t.Fatal(err)
	}
	newRows := []torrent{{archived, "New", 500000000, 45}, {other, "New", 500000000, 45}, {own, "New", 500000000, 45}}
	if err := store.index(ctx, "1234", 1234, newRows, now); err != nil {
		t.Fatal(err)
	}
	for _, want := range []struct {
		hash          string
		imdbID, seeds int64
		cached        bool
	}{{archived, 0, 2, false}, {other, 1000, 2, false}, {own, 1234, 45, true}} {
		got, err := store.findTorrent(ctx, want.hash)
		if err != nil || got.ImdbID != want.imdbID || got.Seeds != want.seeds ||
			got.Name != "Original" || got.Size != 700000000 || got.LastCachedAt.Valid != want.cached {
			t.Errorf("indexed %s = %+v, %v", want.hash, got, err)
		}
	}
}

func TestTorznabQueriesAndReadsNamespacedFeed(t *testing.T) {
	feed := fmt.Sprintf(`<rss xmlns:t="http://torznab.com/schemas/2015/feed"><channel>
	  <item><title>Show S01 1080p</title>
	    <enclosure url="magnet:?xt=urn:btih:%s&dn=show" length="700000000" />
	    <t:attr name="seeders" value="15" />
	  </item>
	  <Item><Title>Show S01 2160p</Title>
	    <Guid>magnet:%%3Fxt%%3Durn%%3Abtih%%3AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA</Guid>
	    <Size>800000000</Size>
	  </Item>
	  <item><title>Skipped item</title><link>https://indexer.example/no-hash</link></item>
	</channel></rss>`, testHash)
	client := testUpstream(func(req *http.Request) (int, string) {
		query := req.URL.Query()
		expected := map[string]string{"t": "tvsearch", "imdbid": "0001234", "season": "1", "ep": "2", "apikey": "membership", "extended": "1", "o": "xml"}
		for key, want := range expected {
			if query.Get(key) != want {
				t.Errorf("query %s = %q, want %q", key, query.Get(key), want)
			}
		}
		return 200, feed
	})
	provider := torznab{client, "https://indexer.example/api", "membership"}
	target := media{Kind: series, ImdbID: 1234, ImdbCode: "tt0001234", Season: 1, Episode: 2}
	rows, err := provider.byIMDb(t.Context(), target, episodeSearch)
	if err != nil || len(rows) != 2 {
		t.Fatalf("parsed feed = %v, %v", rows, err)
	}
	if want := (torrent{testHash, "Show S01 1080p", 700000000, 15}); rows[0] != want {
		t.Errorf("enclosure item = %+v, want %+v", rows[0], want)
	}
	if want := (torrent{strings.Repeat("0", 40), "Show S01 2160p", 800000000, 0}); rows[1] != want {
		t.Errorf("base32 item = %+v, want %+v", rows[1], want)
	}
	if _, err := parseTorznab([]byte(`<error code="100" description="sensitive"/>`)); err == nil || err.Error() != "Torznab error 100" {
		t.Errorf("Torznab error = %v", err)
	}
}

func TestZileanAcceptsNumericAndQuotedSizes(t *testing.T) {
	client := testUpstream(func(r *http.Request) (int, string) {
		if got := r.URL.Query().Get("imdbId"); got != "tt0001234" {
			t.Errorf("Zilean query IMDb ID = %q", got)
		}
		return 200, `[
			{"info_hash":"numeric","raw_title":"Numeric size","size":700000000},
			{"info_hash":"quoted","raw_title":"Quoted size","size":"800000000"},
			{"info_hash":"invalid","raw_title":"Malformed size","size":"unknown"},
			{"info_hash":"missing","raw_title":"Missing size","size":null}
		]`
	})
	rows, err := client.zilean(t.Context(), media{ImdbCode: "tt0001234"}, wholeTitle)
	want := []torrent{{"numeric", "Numeric size", 700000000, 1}, {"quoted", "Quoted size", 800000000, 1}}
	if err != nil || !slices.Equal(rows, want) {
		t.Fatalf("Zilean results = %+v, %v, want %+v", rows, err, want)
	}
}

func TestActiveJSONProviderFormats(t *testing.T) {
	client := testUpstream(func(req *http.Request) (int, string) {
		target := req.URL
		if target.Host == "api.scrapingant.com" {
			query := target.Query()
			if query.Get("x-api-key") != "scraping-key" || query.Get("browser") != "false" || query.Get("timeout") != "9" {
				t.Errorf("ScrapingAnt query = %v", query)
			}
			var err error
			target, err = url.Parse(query.Get("url"))
			if err != nil {
				t.Errorf("ScrapingAnt target: %v", err)
				return 500, "{}"
			}
		}
		switch target.Host {
		case "zileanfortheweebs.midnightignite.me":
			return 200, fmt.Sprintf(`[{"info_hash":%q,"raw_title":"Example 1080p","size":700000000}]`, testHash)
		case "yts.lt":
			return 200, fmt.Sprintf(`{"data":{"movie":{"title":"Example","year":2024,"torrents":[{"hash":%q,"quality":"1080p","type":"web","video_codec":"x264","audio_channels":"2.0","is_repack":"1","size_bytes":700000000,"seeds":14}]}}}`, testHash)
		case "eztv.yt":
			return 200, fmt.Sprintf(`{"torrents":[{"hash":%q,"title":"Example S01E02","size_bytes":"700000000","seeds":5}]}`, testHash)
		case "torrentio.strem.fun":
			return 200, fmt.Sprintf(`{"streams":[{"infoHash":%q,"title":"Example S01E02\n👤 7 💾 1.5 GB"}]}`, testHash)
		case "apibay.org":
			return 200, fmt.Sprintf(`[{"info_hash":%q,"name":"Example 1080p","size":"700000000","seeders":"12"}]`, testHash)
		case "magnetz.eu":
			return 200, fmt.Sprintf(`{"data":[{"info_hash":%q,"name":"Example 1080p","size":700000000,"seeders":11}]}`, testHash)
		default:
			t.Errorf("unexpected provider: %s", target.Host)
			return 500, "{}"
		}
	})
	s := &scraper{upstream: client, key: "scraping-key", gate: make(chan struct{}, 1)}
	target := media{Kind: series, ImdbCode: "tt0001234", ImdbID: 1234, Season: 1, Episode: 2}
	for _, test := range []struct {
		name  string
		fetch func(context.Context, media, searchScope) ([]torrent, error)
		size  float64
		seeds int64
	}{
		{"zilean", client.zilean, 700000000, 1},
		{"yts", client.yts, 700000000, 14},
		{"eztv", s.eztv, 700000000, 5},
		{"torrentio", s.torrentio, 1.5 * (1 << 30), 7},
		{"tpb", s.tpbIMDb, 700000000, 12},
		{"magnetz", func(ctx context.Context, _ media, _ searchScope) ([]torrent, error) {
			return client.magnetz(ctx, "Example")
		}, 700000000, 11},
	} {
		t.Run(test.name, func(t *testing.T) {
			rows, err := test.fetch(t.Context(), target, episodeSearch)
			if err != nil || len(rows) != 1 || rows[0].Hash != testHash || rows[0].Size != test.size || rows[0].Seeds != test.seeds {
				t.Fatalf("provider results = %+v, %v", rows, err)
			}
		})
	}
}

func await[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for test operation")
		var zero T
		return zero
	}
}

func TestFailedIndexWriteLeavesSearchRetryable(t *testing.T) {
	store := testStore(t, ":memory:")
	ctx := t.Context()
	if _, err := store.db.Exec(`
		CREATE TRIGGER reject_marker BEFORE INSERT ON indexed_imdb
		BEGIN SELECT RAISE(ABORT, 'test marker failure'); END;
	`); err != nil {
		t.Fatal(err)
	}

	var providers [4][]provider
	providers[3] = []provider{{"fixture", func(context.Context, media, searchScope) ([]torrent, error) {
		return []torrent{{testHash, "Example 2025 1080p", minFileSize, 5}}, nil
	}}}
	index := newIndexer(ctx, store, providers)
	t.Cleanup(index.close)
	target := media{Kind: movie, ImdbID: 1234, ImdbCode: "tt0001234"}
	items, fresh, err := index.candidates(ctx, target)
	if err != nil || fresh || len(items) != 1 {
		t.Fatalf("search after partial write failure = %v, %v, %v", items, fresh, err)
	}
	if marker, err := store.lastIndexed(ctx, "1234"); err != nil || !marker.IsZero() {
		t.Fatalf("failed write published index marker %v, %v", marker, err)
	}
	if rows, err := store.listTorrents(ctx, target.ImdbID, false); err != nil || len(rows) != 0 {
		t.Fatalf("failed write left torrent rows %v, %v", rows, err)
	}
	if _, err := store.db.Exec("DROP TRIGGER reject_marker"); err != nil {
		t.Fatal(err)
	}
	_, _, err = index.candidates(ctx, target)
	if err != nil {
		t.Fatal(err)
	}
	items, fresh, err = index.candidates(ctx, target)
	if err != nil || !fresh || len(items) != 1 {
		t.Fatalf("search after retry = %v, %v, %v", items, fresh, err)
	}
}

func TestMetaSearchUsesCinemetaToFilterIndependentSources(t *testing.T) {
	const movieID = "tt0001234"
	var accountRequests, keywordRequests atomic.Int32
	otherYear := strings.Repeat("b", 40)
	accountHash := strings.Repeat("d", 40)
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Host {
		case "v3-cinemeta.strem.io":
			if r.URL.Path == "/meta/movie/"+movieID+".json" {
				return 200, `{"meta":{"name":"Example Movie","releaseInfo":"2024"}}`
			}
			return 200, `{}`
		case "bitmagnetfortheweebs.midnightignite.me":
			return 503, "unavailable"
		case "magnetz.eu":
			keywordRequests.Add(1)
			switch r.URL.Query().Get("query") {
			case "Example Movie 2024":
				return 200, fmt.Sprintf(`{"data":[
					{"info_hash":%q,"name":"Example.Movie.2024.1080p","size":700000000,"seeders":4},
					{"info_hash":%q,"name":"Example.Movie.2010.1080p","size":700000000,"seeders":4}
				]}`, testHash, otherYear)
			case "Example Movie":
				return 200, fmt.Sprintf(`{"data":[{"info_hash":%q,"name":"Different.Movie.2024.1080p","size":700000000,"seeders":4}]}`, otherYear)
			default:
				t.Errorf("unexpected Magnetz keyword %q", r.URL.Query().Get("query"))
				return 500, "{}"
			}
		case "api.torbox.app":
			accountRequests.Add(1)
			return 200, fmt.Sprintf(`{"success":true,"data":[{"id":5,"hash":%q,"name":"Example.Movie.2024.2160p","size":700000000}]}`, accountHash)
		default:
			t.Errorf("unexpected upstream host %s", r.URL.Host)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	sources := newProviders(client, box, "", "")
	if len(sources[3]) == 0 {
		t.Fatal("missing movie providers")
	}
	meta := sources[3][len(sources[3])-1]
	if meta.name != "MetaSearch" {
		t.Fatalf("last movie provider is %s", meta.name)
	}
	target := media{Kind: movie, ImdbCode: movieID, ImdbID: 1234}
	got, err := meta.fetch(t.Context(), target, wholeTitle)
	if err != nil || len(got) != 2 || got[0].Hash != testHash || got[1].Hash != accountHash ||
		accountRequests.Load() != 1 || keywordRequests.Load() != 2 {
		t.Fatalf("meta results = %v, %v using %d keyword calls, %d account calls", got, err, keywordRequests.Load(), accountRequests.Load())
	}
	target.ImdbCode = "tt0000001"
	if got, err := meta.fetch(t.Context(), target, wholeTitle); err == nil || len(got) != 0 {
		t.Fatalf("missing Cinemeta metadata returned %v, %v", got, err)
	}
	if accountRequests.Load() != 1 || keywordRequests.Load() != 2 {
		t.Fatal("search continued after Cinemeta failed")
	}
}

func TestEZTVReturnsFirstPageWhenNextPageFails(t *testing.T) {
	var requests []string
	client := testUpstream(func(r *http.Request) (int, string) {
		target, err := url.Parse(r.URL.Query().Get("url"))
		if err != nil {
			t.Errorf("ScrapingAnt target: %v", err)
			return 500, "{}"
		}
		page := target.Query().Get("page")
		requests = append(requests, page)
		if page != "1" {
			return 503, "{}"
		}
		row := fmt.Sprintf(`{"hash":%q,"title":"Example S01E02","size_bytes":"700000000","seeds":5}`, testHash)
		return 200, `{"torrents":[` + strings.Repeat(row+",", 99) + row + `]}`
	})
	s := &scraper{upstream: client, key: "scraping-key", gate: make(chan struct{}, 1)}
	got, err := s.eztv(t.Context(), media{ImdbCode: "tt0001234"}, wholeTitle)
	if err == nil || len(got) != 100 || !slices.Equal(requests, []string{"1", "2"}) {
		t.Fatalf("EZTV rows = %d, pages = %v, err = %v", len(got), requests, err)
	}
}
