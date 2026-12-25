package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDefaultIMDbProviderCatalog(t *testing.T) {
	for _, key := range []string{"", "membership"} {
		catalog := newProviders(&upstream{}, nil, nil, providerKeys{magnetz: key})
		for _, test := range []struct {
			scope searchScope
			extra []string
		}{
			{movieSearch, []string{"The RarBg Torznab", "Zilean", "Torrentio", "YTS", "TPB"}},
			{wholeTitle, []string{"The RarBg Torznab", "Zilean", "EZTV", "TPB"}},
			{seasonPack, nil},
			{episodeSearch, []string{"Torrentio"}},
		} {
			want := []string{"StremThru Torznab", "Bitmagnet Torznab"}
			if key != "" {
				want = append(want, "Magnetz Torznab")
			}
			want = append(want, test.extra...)
			want = append(want, "MetaSearch")
			var got []string
			for _, source := range catalog[test.scope] {
				got = append(got, source.name)
			}
			if !slices.Equal(got, want) {
				t.Errorf("scope %v (membership configured: %t): got %v, want %v", test.scope, key != "", got, want)
			}
		}
	}
}

func TestZileanInstancesContributeToOneIndex(t *testing.T) {
	mirrorHash := strings.Repeat("a", 40)
	client := testUpstream(func(req *http.Request) (int, string) {
		query := req.URL.Query()
		if req.URL.Host == "offline.example" {
			return http.StatusBadGateway, ""
		}
		if req.URL.Path != "/custom/dmm/filtered" || query.Get("imdbId") != "tt0001234" {
			t.Errorf("unexpected Zilean request path and query: %s %v", req.URL.Path, query)
		}
		switch req.URL.Host {
		case "primary.example":
			return http.StatusOK, fmt.Sprintf(`[
				{"info_hash":%q,"raw_title":"Example 1080p","size":700000000}
			]`, testHash)
		case "mirror.example":
			if query.Get("region") != "au" {
				t.Errorf("endpoint query was dropped: %v", query)
			}
			return http.StatusOK, fmt.Sprintf(`[
				{"info_hash":%q,"raw_title":"Example 1080p Web","size":"800000000"},
				{"info_hash":%q,"raw_title":"Example 2160p","size":"900000000"}
			]`, testHash, mirrorHash)
		default:
			t.Errorf("unexpected Zilean endpoint %s", req.URL.Host)
			return http.StatusNotFound, ""
		}
	})
	sources := make(imdbProviders)
	for _, instance := range []struct{ name, endpoint string }{
		{"Zilean Primary", "https://primary.example/custom/dmm/filtered"},
		{"Zilean Offline", "https://offline.example/custom/dmm/filtered"},
		{"Zilean Mirror", "https://mirror.example/custom/dmm/filtered?region=au"},
	} {
		adapter := zileanAdapter{endpoint: instance.endpoint, fetch: client.fetch}
		sources.add(provider{instance.name, adapter.byIMDb}, movieSearch, wholeTitle)
	}
	store := testStore(t, ":memory:")
	index := newIndexer(t.Context(), store, sources)
	t.Cleanup(index.close)

	target := media{Kind: movie, ImdbCode: "tt0001234", ImdbID: 1234}
	results, fresh, err := index.candidates(t.Context(), target)
	if err != nil || fresh || len(results) != 2 {
		t.Fatalf("first index request = %+v, %t, %v", results, fresh, err)
	}
	want := []torrent{
		{testHash, "Example 1080p Web", 800000000, 1},
		{mirrorHash, "Example 2160p", 900000000, 1},
	}
	for i, result := range results {
		if result.torrent != want[i] {
			t.Errorf("result %d = %+v, want %+v", i, result.torrent, want[i])
		}
	}
	rows, err := store.listTorrents(t.Context(), target.ImdbID, false)
	if err != nil || len(rows) != len(want) {
		t.Fatalf("indexed rows = %+v, %v", rows, err)
	}
}

func TestTPBAdapterSharesFetcherAcrossSearchModes(t *testing.T) {
	fetch := func(_ context.Context, endpoint string, params url.Values) ([]byte, error) {
		if endpoint != "https://tpb.example/q.php" || params.Get("orderBy") != "seeds" || params.Get("sortBy") != "desc" {
			t.Errorf("TPB endpoint and parameters = %s %v", endpoint, params)
		}
		switch query := params.Get("q"); query {
		case "tt0001234":
			if params.Has("cat") {
				t.Errorf("unexpected category for IMDb lookup: %v", params)
			}
		case "Example & Other":
			if params.Get("cat") != "200,201,203,207,211,299" {
				t.Errorf("movie keyword categories = %v", params)
			}
		default:
			t.Errorf("unexpected TPB query %q", query)
		}
		return fmt.Appendf(nil, `[{"info_hash":%q,"name":"Example","size":"700000000","seeders":"5"}]`, testHash), nil
	}
	adapter := tpbAdapter{endpoint: "https://tpb.example/q.php", fetch: fetch}
	target := media{Kind: movie, ImdbCode: "tt0001234"}
	imdb, err := adapter.byIMDb(t.Context(), target, movieSearch)
	if err != nil || len(imdb) != 1 || imdb[0].Size != 700000000 {
		t.Fatalf("IMDb results = %+v, %v", imdb, err)
	}
	keyword, err := adapter.byKeyword(t.Context(), "Example & Other", target)
	if err != nil || !slices.Equal(keyword, imdb) {
		t.Errorf("keyword results = %+v, %v, want %+v", keyword, err, imdb)
	}
}

func TestScrapingAntFetcherPreservesTargetQueryAndCancelsWaitingCall(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var requests atomic.Int32
	client := testUpstream(func(req *http.Request) (int, string) {
		if requests.Add(1) != 1 {
			t.Error("another request reached ScrapingAnt")
			return 500, ""
		}
		query := req.URL.Query()
		target, err := url.Parse(query.Get("url"))
		if err != nil || target.Query().Get("q") != "Example & Other" || target.Query().Get("region") != "au" {
			t.Errorf("ScrapingAnt target query = %v, %v", target, err)
		}
		close(started)
		select {
		case <-release:
		case <-req.Context().Done():
		}
		return 200, "[]"
	})
	get := newScrapingAntFetcher(client, "key")
	first := make(chan error, 1)
	go func() {
		_, err := get(t.Context(), "https://tpb.example/q.php?region=au", url.Values{"q": {"Example & Other"}})
		first <- err
	}()
	await(t, started)

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := get(ctx, "https://eztv.example/api/get-torrents", nil)
	if !errors.Is(err, context.Canceled) {
		t.Errorf("waiting fetch = %v, want canceled", err)
	}
	close(release)
	if err := await(t, first); err != nil || requests.Load() != 1 {
		t.Errorf("first fetch = %v, requests = %d", err, requests.Load())
	}
}

func TestTorznabProviderTransports(t *testing.T) {
	t.Run("anonymous The RarBg without ScrapingAnt", func(t *testing.T) {
		testTorznabProviderTransports(t, providerKeys{rarbg: " "})
	})
	t.Run("keyed The RarBg and proxied Torlock", func(t *testing.T) {
		testTorznabProviderTransports(t, providerKeys{rarbg: " trb_fixture+key ", scrapingAnt: "scraping-key"})
	})
}

func testTorznabProviderTransports(t *testing.T, keys providerKeys) {
	t.Helper()
	const torlockHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const rarbgHash = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	var wantAPIKey []string
	if key := strings.TrimSpace(keys.rarbg); key != "" {
		wantAPIKey = []string{key}
	}
	var torlockKeywords, rarbgKeywords, rarbgIMDb atomic.Int32
	feed := func(hash string) string {
		return fmt.Sprintf(`<rss xmlns:t="http://torznab.com/schemas/2015/feed"><channel>
			<item><title>Example.Movie.2024.1080p</title><guid>%s</guid><size>700000000</size>
				<t:attr name="seeders" value="5"/>
			</item>
		</channel></rss>`, hash)
	}
	client := testUpstream(func(req *http.Request) (int, string) {
		switch req.URL.Host {
		case "api.themoviedb.org":
			return 200, `{"id":1,"imdb_id":"tt0001234","title":"Example Movie","release_date":"2024-03-01"}`
		case "bitmagnetfortheweebs.midnightignite.me":
			return 200, `<rss><channel/></rss>`
		case "api.torbox.app":
			return 200, `{"success":true,"data":[]}`
		case "therarbg.to":
			query := req.URL.Query()
			if query.Get("extended") != "1" || query.Get("o") != "xml" {
				t.Error("expected a direct Torznab XML query for The RarBg")
			}
			if req.URL.Path != "/api/torznab" {
				t.Errorf("unexpected The RarBg path %s", req.URL.Path)
			}
			if !slices.Equal(query["apikey"], wantAPIKey) {
				t.Error("unexpected The RarBg API key in target request")
			}
			switch query.Get("t") {
			case "movie":
				rarbgIMDb.Add(1)
				if query.Get("imdbid") != "0001234" || query.Has("q") {
					t.Errorf("unexpected The RarBg IMDb query: %v", query)
				}
				return 200, feed(rarbgHash)
			case "search":
				rarbgKeywords.Add(1)
				if query.Get("q") == "Example Movie" {
					return 200, feed(rarbgHash)
				}
				if query.Get("q") == "Example Movie 2024" {
					return 200, "<rss><channel/></rss>"
				}
			}
			t.Error("unexpected The RarBg lookup")
			return 500, ""
		case "api.scrapingant.com":
			if req.URL.Path != "/v2/general" || keys.scrapingAnt == "" || req.URL.Query().Get("x-api-key") != keys.scrapingAnt {
				t.Errorf("unexpected ScrapingAnt request")
			}
		default:
			t.Errorf("unexpected direct request to %s", req.URL.Host)
			return 500, ""
		}

		target, err := url.Parse(req.URL.Query().Get("url"))
		if err != nil {
			t.Errorf("invalid ScrapingAnt target: %v", err)
			return 500, ""
		}
		if target.Host == "apibay.org" {
			return 200, "[]"
		}
		query := target.Query()
		if query.Get("extended") != "1" || query.Get("o") != "xml" {
			t.Errorf("expected Torznab XML query, got %v", query)
		}
		switch target.Host {
		case "www.torlock.com":
			torlockKeywords.Add(1)
			if target.Path != "/torznab/api" || query.Get("t") != "search" || query.Has("imdbid") || query.Has("apikey") {
				t.Errorf("unexpected Torlock request: %s", target)
			}
			switch query.Get("q") {
			case "Example Movie 2024":
				return 502, ""
			case "Example Movie":
				return 200, feed(torlockHash)
			}

		}
		t.Errorf("unexpected ScrapingAnt target request: %s", target)
		return 500, ""
	})

	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	titles := newTMDBClient(client, testStore(t, ":memory:"), "token")
	sources := newProviders(client, box, titles, keys)[movieSearch]
	target := media{Kind: movie, ImdbCode: "tt0001234", ImdbID: 1234}
	metaSearchHashes := []string{rarbgHash}
	var wantTorlockCalls int32
	if keys.scrapingAnt != "" {
		metaSearchHashes = []string{torlockHash, rarbgHash}
		wantTorlockCalls = 2
	}
	for _, test := range []struct {
		name       string
		wantHashes []string
	}{
		{"The RarBg Torznab", []string{rarbgHash}},
		{"MetaSearch", metaSearchHashes},
	} {
		t.Run(test.name, func(t *testing.T) {
			index := slices.IndexFunc(sources, func(p provider) bool { return p.name == test.name })
			if index < 0 {
				t.Fatalf("provider %s is missing", test.name)
			}
			rows, err := sources[index].fetch(t.Context(), target, movieSearch)
			if err != nil || len(rows) != len(test.wantHashes) {
				t.Fatalf("results = %+v, %v", rows, err)
			}
			for i, row := range rows {
				if row.Hash != test.wantHashes[i] || row.Seeds != 5 || row.Size != 700000000 {
					t.Errorf("unexpected parsed torrent %+v", row)
				}
			}
		})
	}
	if torlockKeywords.Load() != wantTorlockCalls || rarbgKeywords.Load() != 2 || rarbgIMDb.Load() != 1 {
		t.Errorf("Torlock keyword calls: %d, The RarBg keyword calls: %d, The RarBg IMDb calls: %d",
			torlockKeywords.Load(), rarbgKeywords.Load(), rarbgIMDb.Load())
	}
}
