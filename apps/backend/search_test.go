package main

import (
	"context"
	"database/sql"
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
	providers := imdbProviders{movieSearch: {source}}
	index := newIndexer(t.Context(), store, providers)
	t.Cleanup(index.close)
	target := media{Kind: movie, ImdbID: 1234, ImdbCode: "tt0001234"}
	type result struct {
		fresh bool
		err   error
	}
	first := make(chan result, 1)
	go func() {
		fresh, err := index.ensureIndexed(t.Context(), target)
		first <- result{fresh, err}
	}()
	await(t, started)
	shared := index.enqueue("1234", target, movieSearch)
	release <- struct{}{}
	firstResult := await(t, first)
	await(t, shared.done)
	if got := calls.Load(); got != 1 || firstResult.err != nil || firstResult.fresh {
		t.Fatalf("first search = %+v, provider calls = %d", firstResult, got)
	}

	assertRows := func(want ...string) {
		t.Helper()
		rows, err := store.listTorrents(t.Context(), target.ImdbID, false)
		if err != nil {
			t.Fatal(err)
		}
		var hashes []string
		for _, row := range rows {
			hashes = append(hashes, row.Hash)
		}
		slices.Sort(hashes)
		if !slices.Equal(hashes, want) {
			t.Fatalf("indexed hashes = %v, want %v", hashes, want)
		}
	}
	assertRows(testHash)
	if fresh, err := index.ensureIndexed(t.Context(), target); err != nil || !fresh {
		t.Fatalf("fresh index = %v, %v", fresh, err)
	}
	_, err := store.db.Exec("UPDATE indexed_imdb SET last_indexed_at = ? WHERE index_key = '1234'", time.Now().Add(-48*time.Hour).UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if fresh, err := index.ensureIndexed(t.Context(), target); err != nil || fresh {
		t.Fatalf("stale index = %v, %v", fresh, err)
	}
	assertRows(testHash)
	await(t, started)
	refresh := index.enqueue("1234", target, movieSearch)
	release <- struct{}{}
	await(t, refresh.done)
	if fresh, err := index.ensureIndexed(t.Context(), target); err != nil || !fresh || calls.Load() != 2 {
		t.Fatalf("refreshed index = %v, %v (calls: %d)", fresh, err, calls.Load())
	}
	assertRows(testHash, strings.Repeat("e", 40))
}

func TestEpisodeIndexWaitsForMissingScopeButNotStaleScope(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	target := media{Kind: series, ImdbID: 1234, ImdbCode: "tt0001234", Season: 2, Episode: 3}
	showKey, seasonKey, episodeKey := indexKey(target, wholeTitle), indexKey(target, seasonPack), indexKey(target, episodeSearch)
	now := time.Now()
	if err := store.index(ctx, showKey, target.ImdbID, nil, now); err != nil {
		t.Fatal(err)
	}
	if err := store.index(ctx, seasonKey, target.ImdbID, nil, now.Add(-24*time.Hour)); err != nil {
		t.Fatal(err)
	}

	started := make(chan searchScope, 3)
	episodeRelease, seasonRelease := make(chan struct{}), make(chan struct{})
	fixture := func(release <-chan struct{}, rows []torrent) []provider {
		return []provider{{"fixture", func(ctx context.Context, _ media, scope searchScope) ([]torrent, error) {
			started <- scope
			select {
			case <-release:
				return rows, nil
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}}}
	}
	ix := newIndexer(ctx, store, imdbProviders{
		wholeTitle:    fixture(nil, nil),
		seasonPack:    fixture(seasonRelease, nil),
		episodeSearch: fixture(episodeRelease, []torrent{{testHash, "Example S02E03 1080p", minFileSize, 5}}),
	})
	t.Cleanup(ix.close)

	type result struct {
		fresh bool
		err   error
	}
	first := make(chan result, 1)
	go func() {
		fresh, err := ix.ensureIndexed(ctx, target)
		first <- result{fresh, err}
	}()
	if scope := await(t, started); scope != episodeSearch {
		t.Fatalf("first refresh scope = %v; want missing episode", scope)
	}
	select {
	case got := <-first:
		t.Fatalf("first request returned before the episode finished: %+v", got)
	default:
	}
	close(episodeRelease)
	if scope := await(t, started); scope != seasonPack {
		t.Fatalf("background refresh scope = %v; want stale season", scope)
	}
	if got := await(t, first); got.fresh || got.err != nil {
		t.Fatalf("first request = %+v; want success, not fresh", got)
	}
	stamps, err := store.indexTimestamps(ctx, showKey, seasonKey, episodeKey)
	if err != nil || len(stamps) != 3 || !isFresh(stamps[episodeKey], target) || isFresh(stamps[seasonKey], target) {
		t.Fatalf("timestamps before season refresh finishes = %v, %v", stamps, err)
	}
	if rows, err := store.listTorrents(ctx, target.ImdbID, false); err != nil || len(rows) != 1 || rows[0].Hash != testHash {
		t.Fatalf("saved episode rows = %v, %v", rows, err)
	}
	seasonJob := ix.enqueue(seasonKey, target, seasonPack)
	close(seasonRelease)
	await(t, seasonJob.done)
	if fresh, err := ix.ensureIndexed(ctx, target); err != nil || !fresh {
		t.Fatalf("index after season refresh = %t, %v; want fresh", fresh, err)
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
	if err := store.markChecked(ctx, []string{own}, []string{own}, nil); err != nil {
		t.Fatal(err)
	}
	newRows := []torrent{{archived, "New", 500000000, 45}, {other, "New", 500000000, 45}, {own, "New", 500000000, 45}}
	if err := store.index(ctx, "1234", 1234, newRows, now); err != nil {
		t.Fatal(err)
	}
	if err := store.index(ctx, "1234", 1234, []torrent{{own, "New", 500000000, 1}}, now.Add(time.Second)); err != nil {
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
		if len(query["t"]) != 1 || len(query["apikey"]) != 1 {
			t.Errorf("query includes duplicate search type or API key: %v", query)
		}
		expected := map[string]string{"apikey": "membership", "extended": "1", "o": "xml", "instance": "mirror"}
		if query.Get("t") == "search" {
			expected["q"], expected["imdbid"], expected["season"], expected["ep"] = "Show S01E02", "", "", ""
		} else {
			expected["t"], expected["imdbid"], expected["season"], expected["ep"] = "tvsearch", "0001234", "1", "2"
		}
		for key, want := range expected {
			if query.Get(key) != want {
				t.Errorf("query %s = %q, want %q", key, query.Get(key), want)
			}
		}
		return 200, feed
	})
	provider := torznab{endpoint: "https://indexer.example/api?t=default&apikey=default&instance=mirror", fetch: client.fetch, apiKey: "membership"}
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
	keywordRows, err := provider.byKeyword(t.Context(), "Show S01E02", target)
	if err != nil || !slices.Equal(keywordRows, rows) {
		t.Errorf("keyword results = %+v, %v, want %+v", keywordRows, err, rows)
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
	adapter := zileanAdapter{endpoint: "https://indexer.example/dmm/filtered", fetch: client.fetch}
	rows, err := adapter.byIMDb(t.Context(), media{ImdbCode: "tt0001234"}, movieSearch)
	want := []torrent{{"numeric", "Numeric size", 700000000, 1}, {"quoted", "Quoted size", 800000000, 1}}
	if err != nil || !slices.Equal(rows, want) {
		t.Fatalf("Zilean results = %+v, %v, want %+v", rows, err, want)
	}
}

func TestYTSBuildsSceneNames(t *testing.T) {
	client := testUpstream(func(r *http.Request) (int, string) {
		if got := r.URL.Query().Get("imdb_id"); got != "tt10838180" {
			t.Errorf("YTS query IMDb ID = %q", got)
		}
		return 200, `{"data":{"movie":{"title":"Example","year":2021,"torrents":[
			{"hash":"empty","quality":"720p","type":"web","video_codec":"x264","audio_channels":"2.0","is_repack":"","size_bytes":700000000,"seeds":14},
			{"hash":"flagged","quality":"1080p","type":"web","video_codec":"x264","audio_channels":"2.0","is_repack":1,"size_bytes":800000000,"seeds":12},
			{"hash":"bluray","quality":"2160p","type":"bluray","video_codec":"x265","audio_channels":"5.1","size_bytes":900000000,"seeds":10},
			{"hash":"other","quality":"3D","type":"other","video_codec":"x264","audio_channels":"","size_bytes":600000000,"seeds":3}
		]}}}`
	})
	adapter := ytsAdapter{endpoint: "https://yts.lt/api/v2/movie_details.json", fetch: client.fetch}
	rows, err := adapter.byIMDb(t.Context(), media{Kind: movie, ImdbCode: "tt10838180"}, movieSearch)
	want := []torrent{
		{"empty", "Example.2021.720p.WEBRip.x264.2.0-YTS", 700000000, 14},
		{"flagged", "Example.2021.1080p.WEBRip.x264.2.0-YTS", 800000000, 12},
		{"bluray", "Example.2021.2160p.BluRay.x265.5.1-YTS", 900000000, 10},
		{"other", "Example.2021.3D.x264-YTS", 600000000, 3},
	}
	if err != nil || !slices.Equal(rows, want) {
		t.Fatalf("YTS results = %+v, %v, want %+v", rows, err, want)
	}
}

func TestYTSDropsMissingYear(t *testing.T) {
	client := testUpstream(func(*http.Request) (int, string) {
		return 200, `{"data":{"movie":{"title":"Example","torrents":[
			{"hash":"a","quality":"1080p","type":"web","video_codec":"x264","audio_channels":"2.0","size_bytes":700000000,"seeds":14}]}}}`
	})
	adapter := ytsAdapter{endpoint: "https://yts.lt/api/v2/movie_details.json", fetch: client.fetch}
	rows, err := adapter.byIMDb(t.Context(), media{Kind: movie, ImdbCode: "tt10838180"}, movieSearch)
	if err != nil || len(rows) != 1 || rows[0].Name != "Example.1080p.WEBRip.x264.2.0-YTS" {
		t.Fatalf("YTS results = %+v, %v", rows, err)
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
			return 200, fmt.Sprintf(`{"data":{"movie":{"title":"Example","year":2024,"torrents":[{"hash":%q,"quality":"1080p","type":"web","video_codec":"x264","audio_channels":"2.0","size_bytes":700000000,"seeds":14}]}}}`, testHash)
		case "eztv.yt":
			return 200, fmt.Sprintf(`{"torrents":[{"hash":%q,"title":"Example S01E02","size_bytes":"700000000","seeds":5}]}`, testHash)
		case "torrentio.strem.fun":
			if target.Path != "/qualityfilter=threed,scr,cam/stream/series/tt0001234:1:2.json" {
				t.Errorf("Torrentio episode request path = %q", target.Path)
			}
			return 200, fmt.Sprintf(`{"streams":[{"infoHash":%q,"title":"Example S01E02\n👤 7 💾 1.5 GB"}]}`, testHash)
		case "apibay.org":
			return 200, fmt.Sprintf(`[{"info_hash":%q,"name":"Example 1080p","size":"700000000","seeders":"12"}]`, testHash)
		default:
			t.Errorf("unexpected provider: %s", target.Host)
			return 500, "{}"
		}
	})
	scraped := newScrapingAntFetcher(client, "scraping-key")
	target := media{Kind: series, ImdbCode: "tt0001234", ImdbID: 1234, Season: 1, Episode: 2}
	for _, test := range []struct {
		name  string
		fetch func(context.Context, media, searchScope) ([]torrent, error)
		size  float64
		seeds int64
	}{
		{"zilean", zileanAdapter{"https://zileanfortheweebs.midnightignite.me/dmm/filtered", client.fetch}.byIMDb, 700000000, 1},
		{"yts", ytsAdapter{"https://yts.lt/api/v2/movie_details.json", client.fetch}.byIMDb, 700000000, 14},
		{"eztv", eztvAdapter{"https://eztv.yt/api/get-torrents", scraped}.byIMDb, 700000000, 5},
		{"torrentio", torrentioAdapter{"https://torrentio.strem.fun/qualityfilter=threed,scr,cam/stream", scraped}.byIMDb, 1.5 * (1 << 30), 7},
		{"tpb", tpbAdapter{"https://apibay.org/q.php", scraped}.byIMDb, 700000000, 12},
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

	providers := imdbProviders{movieSearch: {{"fixture", func(context.Context, media, searchScope) ([]torrent, error) {
		return []torrent{{testHash, "Example 2025 1080p", minFileSize, 5}}, nil
	}}}}
	index := newIndexer(ctx, store, providers)
	t.Cleanup(index.close)
	target := media{Kind: movie, ImdbID: 1234, ImdbCode: "tt0001234"}
	if fresh, err := index.ensureIndexed(ctx, target); err == nil || !strings.Contains(err.Error(), "test marker failure") || fresh {
		t.Fatalf("index after write failure = %v, %v", fresh, err)
	}
	if stamps, err := store.indexTimestamps(ctx, "1234"); err != nil || len(stamps) != 0 {
		t.Fatalf("failed write published index marker %v, %v", stamps, err)
	}
	if rows, err := store.listTorrents(ctx, target.ImdbID, false); err != nil || len(rows) != 0 {
		t.Fatalf("failed write left torrent rows %v, %v", rows, err)
	}
	if _, err := store.db.Exec("DROP TRIGGER reject_marker"); err != nil {
		t.Fatal(err)
	}
	if fresh, err := index.ensureIndexed(ctx, target); err != nil || fresh {
		t.Fatalf("index retry = %v, %v", fresh, err)
	}
	if fresh, err := index.ensureIndexed(ctx, target); err != nil || !fresh {
		t.Fatalf("index after retry = %v, %v", fresh, err)
	}
	if rows, err := store.listTorrents(ctx, target.ImdbID, false); err != nil || len(rows) != 1 || rows[0].Hash != testHash {
		t.Fatalf("rows after retry = %v, %v", rows, err)
	}
}

func TestMetaSearchUsesTMDBToFilterIndependentSources(t *testing.T) {
	var accountRequests, keywordRequests atomic.Int32
	var tmdbDown atomic.Bool
	otherYear := strings.Repeat("b", 40)
	accountHash := strings.Repeat("d", 40)
	showHash := strings.Repeat("e", 40)
	storedHash := strings.Repeat("f", 40)
	feeds := map[string]string{
		"Example Movie 2024": fmt.Sprintf(`<item><guid>%s</guid><title>Example.Movie.2024.1080p</title><size>700000000</size></item>
			<item><guid>%s</guid><title>Example.Movie.2010.1080p</title><size>700000000</size></item>`, testHash, otherYear),
		"Example Movie": fmt.Sprintf(`<item><guid>%s</guid><title>Different.Movie.2024.1080p</title><size>700000000</size></item>`, otherYear),
		"Example Show 2001": fmt.Sprintf(`<item><guid>%s</guid><title>Example.Show.2003.S01.1080p</title><size>700000000</size></item>
			<item><guid>%s</guid><title>Example.Show.2010.S01.1080p</title><size>700000000</size></item>`, showHash, otherYear),
		"Example Show":      "",
		"Stored Show":       fmt.Sprintf(`<item><guid>%s</guid><title>Stored.Show.S01.1080p</title><size>700000000</size></item>`, storedHash),
		"Renamed Show":      "",
		"Stored Show 2020":  "",
		"Renamed Show 2020": "",
	}
	fake := &fakeTMDB{t: t, calls: map[string]int{}, routes: map[string]func(*http.Request) (int, string){
		"/movie/tt0001234": func(r *http.Request) (int, string) {
			if r.URL.Query().Get("language") != tmdbLanguage || r.URL.Query().Get("append_to_response") != "release_dates" {
				t.Errorf("movie lookup query = %v", r.URL.Query())
			}
			return 200, `{"id":12,"imdb_id":"tt0001234","title":"Example Movie","release_date":"2024-03-01"}`
		},
		"/movie/tt0000001": func(*http.Request) (int, string) { return 404, `{"success":false}` },
		"/find/tt0000005":  findReply(`{"id":99}`, `{"id":5}`),
		"/tv/5":            reply(`{"id":5,"name":"Example Show","status":"Ended","first_air_date":"2001-01-01","last_air_date":"2004-06-01","external_ids":{"imdb_id":"tt0000005"}}`),
		"/tv/6": func(*http.Request) (int, string) {
			if tmdbDown.Load() {
				return 500, "{}"
			}
			return 200, `{"id":6,"name":"Renamed Show","status":"Returning Series","first_air_date":"2020-01-01","external_ids":{"imdb_id":"tt0000006"}}`
		},
	}}
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Host {
		case "api.themoviedb.org":
			return fake.serve(r)
		case "bitmagnetfortheweebs.midnightignite.me":
			keywordRequests.Add(1)
			items, ok := feeds[r.URL.Query().Get("q")]
			if !ok {
				t.Errorf("unexpected Bitmagnet keyword %q", r.URL.Query().Get("q"))
				return 500, "{}"
			}
			return 200, "<rss><channel>" + items + "</channel></rss>"
		case "therarbg.to":
			return 200, `<rss><channel/></rss>`
		case "api.torbox.app":
			accountRequests.Add(1)
			return 200, fmt.Sprintf(`{"success":true,"data":[{"id":5,"hash":%q,"name":"Example.Movie.2024.2160p","size":700000000}]}`, accountHash)
		default:
			t.Errorf("unexpected upstream host %s", r.URL.Host)
			return 500, "{}"
		}
	})
	store := testStore(t, ":memory:")
	titles := newTMDBClient(client, store, "v4.token")
	titles.now = func() time.Time { return catalogNow }
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	sources := newProviders(client, box, titles, providerKeys{})
	meta := sources[movieSearch][len(sources[movieSearch])-1]
	if meta.name != "MetaSearch" {
		t.Fatalf("last movie provider is %s", meta.name)
	}
	hashes := func(target media) []string {
		t.Helper()
		got, err := meta.fetch(t.Context(), target, wholeTitle)
		if err != nil {
			t.Fatalf("%s search failed: %v", target.ImdbCode, err)
		}
		var out []string
		for _, item := range got {
			out = append(out, item.Hash)
		}
		return out
	}

	// Movies are read from TMDB by IMDb code once, then from the store. The
	// TorBox account list is fetched once and reused.
	movieTarget := media{Kind: movie, ImdbCode: "tt0001234", ImdbID: 1234}
	for range 2 {
		if got := hashes(movieTarget); !slices.Equal(got, []string{testHash, accountHash}) {
			t.Fatalf("movie results = %v", got)
		}
	}
	if fake.count("/movie/tt0001234") != 1 || accountRequests.Load() != 1 || keywordRequests.Load() != 4 {
		t.Fatalf("movie lookups = %d, keyword calls = %d, account calls = %d",
			fake.count("/movie/tt0001234"), keywordRequests.Load(), accountRequests.Load())
	}

	// An unknown title fails before any keyword search.
	if got, err := meta.fetch(t.Context(), media{Kind: movie, ImdbCode: "tt0000001", ImdbID: 1}, wholeTitle); err == nil || len(got) != 0 {
		t.Fatalf("unknown title returned %v, %v", got, err)
	}
	if accountRequests.Load() != 1 || keywordRequests.Load() != 4 {
		t.Fatal("search continued without a title")
	}

	// A new series is found first, and its aired years filter results.
	if got := hashes(media{Kind: series, ImdbCode: "tt0000005", ImdbID: 5}); !slices.Equal(got, []string{showHash}) {
		t.Fatalf("series results = %v", got)
	}
	if fake.count("/find/tt0000005") != 1 || fake.count("/tv/5") != 1 {
		t.Fatalf("series find = %d, details = %d", fake.count("/find/tt0000005"), fake.count("/tv/5"))
	}

	// A series a catalog already stored needs no TMDB call, and a failed refresh
	// of a stale row still searches by the stored title.
	stored := tmdbTitle{Kind: series, TmdbID: 6, ImdbCode: "tt0000006", Title: "Stored Show", Status: "Returning Series",
		FirstYear: sql.NullInt64{Int64: 2020, Valid: true}, CheckedAt: catalogNow.UnixMilli()}
	if err := store.saveTmdbTitle(t.Context(), stored); err != nil {
		t.Fatal(err)
	}
	showTarget := media{Kind: series, ImdbCode: "tt0000006", ImdbID: 6}
	if got := hashes(showTarget); !slices.Equal(got, []string{storedHash}) || fake.count("/find/tt0000006")+fake.count("/tv/6") != 0 {
		t.Fatalf("stored series results = %v", got)
	}
	stored.CheckedAt = catalogNow.Add(-seriesRecheckTTL).UnixMilli()
	if err := store.saveTmdbTitle(t.Context(), stored); err != nil {
		t.Fatal(err)
	}
	tmdbDown.Store(true)
	if got := hashes(showTarget); !slices.Equal(got, []string{storedHash}) || fake.count("/tv/6") != 1 {
		t.Fatalf("series results during outage = %v", got)
	}
	tmdbDown.Store(false)
	if got := hashes(showTarget); len(got) != 0 || fake.count("/tv/6") != 2 {
		t.Fatalf("renamed series results = %v", got)
	}
}

func TestMagnetzRequiresMembershipKey(t *testing.T) {
	client := testUpstream(func(r *http.Request) (int, string) {
		query := r.URL.Query()
		if r.URL.Host != "magnetz.eu" || r.URL.Path != "/api/torznab" ||
			query.Get("apikey") != "membership" || query.Get("t") != "movie" || query.Get("imdbid") != "0001234" {
			t.Errorf("expected a keyed Magnetz Torznab IMDb lookup")
		}
		return 200, `<rss><channel/></rss>`
	})
	findMagnetz := func(key string) provider {
		sources := newProviders(client, nil, nil, providerKeys{magnetz: key})
		for _, source := range sources[movieSearch] {
			if source.name == "Magnetz Torznab" {
				return source
			}
		}
		return provider{}
	}
	if got := findMagnetz(" "); got.fetch != nil {
		t.Fatal("Magnetz was registered for an empty key")
	}
	source := findMagnetz(" membership ")
	if source.fetch == nil {
		t.Fatal("Magnetz was not registered for a configured key")
	}
	target := media{Kind: movie, ImdbCode: "tt0001234", ImdbID: 1234}
	if _, err := source.fetch(t.Context(), target, movieSearch); err != nil {
		t.Fatal(err)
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
	scraped := newScrapingAntFetcher(client, "scraping-key")
	adapter := eztvAdapter{endpoint: "https://eztv.example/api/get-torrents", fetch: scraped}
	got, err := adapter.byIMDb(t.Context(), media{ImdbCode: "tt0001234"}, wholeTitle)
	if err == nil || len(got) != 100 || !slices.Equal(requests, []string{"1", "2"}) {
		t.Fatalf("EZTV rows = %d, pages = %v, err = %v", len(got), requests, err)
	}
}

func TestArchivedAndOtherTitleHashesExcludedFromIndexReads(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	target := media{Kind: movie, ImdbID: 1234, ImdbCode: "tt0001234"}
	active := strings.Repeat("d", 40)
	other := torrent{strings.Repeat("e", 40), "other title", minFileSize, 100}
	if _, err := store.createTorrent(ctx, indexedTorrent{torrent: other, ImdbID: 5678}); err != nil {
		t.Fatal(err)
	}
	rows := []torrent{{active, "active", minFileSize, 10}, other}
	for i, id := range []int64{0, 1234, 5678} {
		hash := strings.Repeat(string(rune('a'+i)), 40)
		row := torrent{hash, "archived", minFileSize, 1}
		if _, err := store.createTorrent(ctx, indexedTorrent{torrent: row, ImdbID: id}); err != nil {
			t.Fatal(err)
		}
		if _, err := store.archiveTorrent(ctx, hash); err != nil {
			t.Fatal(err)
		}
		rows = append(rows, torrent{strings.ToUpper(hash), "rediscovered", minFileSize, 500})
	}
	source := provider{"test", func(context.Context, media, searchScope) ([]torrent, error) { return rows, nil }}
	idx := newIndexer(ctx, store, imdbProviders{movieSearch: {source}})
	defer idx.close()
	for _, wantFresh := range []bool{false, true} {
		if fresh, err := idx.ensureIndexed(ctx, target); err != nil || fresh != wantFresh {
			t.Fatalf("index = %v, %v; want fresh %v", fresh, err, wantFresh)
		}
		got, err := store.listTorrents(ctx, target.ImdbID, false)
		if err != nil || len(got) != 1 || got[0].Hash != active {
			t.Fatalf("index candidates (fresh %v) = %+v, %v", wantFresh, got, err)
		}
	}
}

func TestIndexKeepsTorrentsOnTorBoxCooldown(t *testing.T) {
	ctx := t.Context()
	target := media{Kind: movie, ImdbID: 1234, ImdbCode: "tt0001234"}
	active, miss, partial := strings.Repeat("a", 40), strings.Repeat("b", 40), strings.Repeat("c", 40)
	rows := []torrent{{active, "Movie 1080p", minFileSize, 5}, {miss, "Movie 1080p", minFileSize, 5}, {partial, "Movie 1080p", minFileSize, 5}}
	store := testStore(t, ":memory:")
	for _, row := range rows[1:] {
		if _, err := store.createTorrent(ctx, indexedTorrent{torrent: row, ImdbID: target.ImdbID}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size,imdb_id) VALUES (?, 'Other.mkv', ?, 5678)`, partial, minFileSize); err != nil {
		t.Fatal(err)
	}
	if err := store.markChecked(ctx, []string{miss, partial}, []string{partial}, nil); err != nil {
		t.Fatal(err)
	}
	source := provider{"fixture", func(context.Context, media, searchScope) ([]torrent, error) { return rows, nil }}
	idx := indexer{ctx: ctx, store: store, providers: imdbProviders{movieSearch: {source}}}
	if err := idx.refresh(&indexJob{key: indexKey(target, movieSearch), target: target, scope: movieSearch}); err != nil {
		t.Fatal(err)
	}
	stored, err := store.listTorrents(ctx, target.ImdbID, false)
	if err != nil || len(stored) != len(rows) {
		t.Fatalf("stored torrents = %+v, err = %v; want all three hashes", stored, err)
	}
	batch, rest, err := store.nextProbeBatch(ctx, target, candidatesFromIndex(stored, target))
	if err != nil || len(batch) != 1 || batch[0].Hash != active || len(rest) != 0 {
		t.Fatalf("probe batch = %+v, remaining = %+v, err = %v; want only %s", batch, rest, err, active)
	}
}

func TestMergeDiscoveredTorrentsKeepsBestKnownFields(t *testing.T) {
	merged := mergeDiscoveredTorrents([]torrent{
		{testHash, "Show", minFileSize + 42, 8},
		{strings.ToUpper(testHash), "Show 2160p", minFileSize, 1001},
		{strings.Repeat("a", 40), "Tiny release", minFileSize - 1, 50},
		{strings.Repeat("b", 40), "", minFileSize, 1},
		{"invalid", "Bad hash", minFileSize, 1},
	})
	want := []torrent{{testHash, "Show 2160p", minFileSize + 42, 999}}
	if !slices.Equal(merged, want) {
		t.Fatalf("merged torrents = %+v, want %+v", merged, want)
	}
}
