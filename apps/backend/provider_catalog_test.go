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
		catalog := newProviders(&upstream{}, nil, "", key)
		for _, test := range []struct {
			scope searchScope
			extra []string
		}{
			{movieSearch, []string{"Zilean", "Torrentio", "YTS", "TPB"}},
			{wholeTitle, []string{"Zilean", "EZTV", "TPB"}},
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
