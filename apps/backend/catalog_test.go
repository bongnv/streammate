package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

var catalogNow = time.Date(2025, 6, 15, 12, 0, 0, 0, time.UTC)

func TestMovieReleaseRule(t *testing.T) {
	ms := func(day string) sql.NullInt64 {
		at, _ := time.Parse(time.DateOnly, day)
		return sql.NullInt64{Int64: at.UnixMilli(), Valid: true}
	}
	noData := tmdbTitle{}
	homeOut := tmdbTitle{HasReleaseData: true, FirstRelease: ms("2025-01-01"), HomeRelease: ms("2025-03-01")}
	homeLater := tmdbTitle{HasReleaseData: true, FirstRelease: ms("2025-06-01"), HomeRelease: ms("2025-08-01")}
	cinemaOnly := tmdbTitle{HasReleaseData: true, FirstRelease: ms("2025-06-01")}
	for _, test := range []struct {
		name  string
		date  string
		title tmdbTitle
		want  bool
	}{
		{"no date and no data", "", noData, true},
		{"no date and home release out", "", homeOut, true},
		{"no date and home release later", "", homeLater, false},
		{"no date and cinema only", "", cinemaOnly, false},
		{"invalid date", "June 2025", homeLater, true},
		{"future date", "2025-07-01", homeOut, false},
		{"over a year old", "2024-06-01", cinemaOnly, true},
		{"recent and no data", "2025-06-01", noData, true},
		{"recent and home release out", "2025-01-01", homeOut, true},
		{"recent and home release later", "2025-06-01", homeLater, false},
		{"recent and cinema only", "2025-06-01", cinemaOnly, false},
	} {
		got := false
		switch movieVerdict(test.date, catalogNow) {
		case releaseKeep:
			got = true
		case releaseCheck:
			got = movieOut(test.date, test.title, catalogNow)
		}
		if got != test.want {
			t.Errorf("%s: released = %v, want %v", test.name, got, test.want)
		}
	}
}

func TestFamousPerson(t *testing.T) {
	if got := normalizeName("  Amélie,  Spider-Man!  "); got != "amelie spiderman" {
		t.Errorf("normalizeName = %q", got)
	}
	known := []tmdbItem{{VoteCount: 5000}}
	famous := tmdbPerson{ID: 1, Name: "Pénélope Cruz", ProfilePath: "/p.jpg", Popularity: 20, KnownFor: known}
	for _, test := range []struct {
		name   string
		people []tmdbPerson
		want   int64 // accepted person ID, or 0
	}{
		{"famous", []tmdbPerson{famous}, 1},
		{"more popular person with another name", []tmdbPerson{{ID: 2, Name: "Penelope Ann Miller", Popularity: 90}, famous}, 1},
		{"most popular namesake wins", []tmdbPerson{{ID: 3, Name: "Penelope Cruz", Popularity: 5, ProfilePath: "/q.jpg", KnownFor: known}, famous}, 1},
		{"no fallback to a lesser namesake", []tmdbPerson{{ID: 4, Name: "Penelope Cruz", Popularity: 30}, famous}, 0},
		{"no match", []tmdbPerson{{ID: 5, Name: "Penelope Ann Miller", ProfilePath: "/p.jpg", Popularity: 20, KnownFor: known}}, 0},
		{"no photo", []tmdbPerson{{ID: 6, Name: "Penelope Cruz", Popularity: 20, KnownFor: known}}, 0},
		{"not popular", []tmdbPerson{{ID: 7, Name: "Penelope Cruz", ProfilePath: "/p.jpg", Popularity: 1, KnownFor: known}}, 0},
		{"few votes", []tmdbPerson{{ID: 8, Name: "Penelope Cruz", ProfilePath: "/p.jpg", Popularity: 20, KnownFor: []tmdbItem{{VoteCount: 99}}}}, 0},
	} {
		person, ok := famousPerson(test.people, "penelope cruz")
		if got := map[bool]int64{true: person.ID}[ok]; got != test.want {
			t.Errorf("%s: accepted %d, want %d", test.name, got, test.want)
		}
	}
}

// fakeTMDB serves TMDB requests from a path table and counts calls per path.
type fakeTMDB struct {
	t      *testing.T
	mu     sync.Mutex
	calls  map[string]int
	routes map[string]func(*http.Request) (int, string)
}

func (f *fakeTMDB) serve(r *http.Request) (int, string) {
	if r.URL.Host != "api.themoviedb.org" || r.Header.Get("Authorization") != "Bearer v4.token" {
		f.t.Errorf("TMDB request %s with %q", r.URL.Redacted(), r.Header.Get("Authorization"))
	}
	if r.URL.Query().Get("api_key") != "" {
		f.t.Errorf("v4 token request also sent api_key: %s", r.URL.Redacted())
	}
	path := strings.TrimPrefix(r.URL.Path, "/3")
	f.mu.Lock()
	f.calls[path]++
	f.mu.Unlock()
	if route, ok := f.routes[path]; ok {
		return route(r)
	}
	f.t.Errorf("unexpected TMDB request %s", r.URL.Redacted())
	return 404, "{}"
}

func (f *fakeTMDB) count(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls[path]
}

func catalogServer(t *testing.T, routes map[string]func(*http.Request) (int, string)) (http.Handler, *fakeTMDB, *storage) {
	fake := &fakeTMDB{t: t, calls: map[string]int{}, routes: routes}
	store := testStore(t, ":memory:")
	tmdb := newTMDBClient(testUpstream(fake.serve), store, "v4.token")
	tmdb.now = func() time.Time { return catalogNow }
	app := &server{store: store, tmdb: tmdb, keys: configSet("secret", false)}
	return app.routes(), fake, store
}

func reply(body string) func(*http.Request) (int, string) {
	return func(*http.Request) (int, string) { return 200, body }
}

func movieDetails(imdb string, releases ...string) func(*http.Request) (int, string) {
	return func(r *http.Request) (int, string) {
		if r.URL.Query().Get("append_to_response") != "release_dates" {
			return 400, "{}"
		}
		results := ""
		if len(releases) > 0 {
			results = fmt.Sprintf(`{"iso_3166_1":"US","release_dates":[%s]}`, strings.Join(releases, ","))
		}
		return 200, fmt.Sprintf(`{"imdb_id":%q,"release_dates":{"results":[%s]}}`, imdb, results)
	}
}

func release(day string, kind int) string {
	return fmt.Sprintf(`{"release_date":"%sT00:00:00.000Z","type":%d}`, day, kind)
}

type catalogResponse struct {
	Metas []metaPreview `json:"metas"`
}

func TestCatalogManifestAndRoutes(t *testing.T) {
	handler, _, _ := catalogServer(t, nil)
	plain := decode[map[string]any](t, request(t, handler, "GET", "/secret/manifest.json", "", "", 200))
	if catalogs := plain["catalogs"].([]any); len(catalogs) != 0 || len(plain["resources"].([]any)) != 1 {
		t.Fatalf("stream only manifest = %v", plain)
	}
	full := decode[struct {
		Catalogs []struct {
			Type, ID, Name string
			Extra          []struct {
				Name       string
				IsRequired bool
				Options    []string
			}
		}
		IDPrefixes []string
		Resources  []struct {
			Name       string
			IDPrefixes []string
		}
	}](t, request(t, handler, "GET", "/secret/catalog=au/manifest.json", "", "", 200))
	if len(full.Catalogs) != 18 || len(full.Resources) != 3 || full.Resources[1].Name != "catalog" ||
		full.Resources[2].Name != "meta" || !slices.Equal(full.Resources[2].IDPrefixes, []string{"tt"}) {
		t.Fatalf("catalog manifest has %d catalogs and resources %v", len(full.Catalogs), full.Resources)
	}
	if !slices.Equal(full.IDPrefixes, []string{"tt"}) || !slices.Equal(full.Resources[0].IDPrefixes, []string{"tt"}) {
		t.Errorf("manifest idPrefixes = %v, stream resource idPrefixes = %v", full.IDPrefixes, full.Resources[0].IDPrefixes)
	}
	first, trending, search := full.Catalogs[0], full.Catalogs[3], full.Catalogs[17]
	if first.Type != movie || first.ID != "streammate.popular" || first.Name != "Popular" ||
		len(first.Extra) != 2 || first.Extra[0].Name != "genre" || first.Extra[0].IsRequired ||
		len(first.Extra[0].Options) != 19 || first.Extra[1].Name != "skip" {
		t.Errorf("first catalog = %+v", first)
	}
	if trending.Type != series || trending.ID != "streammate.trending" || len(trending.Extra) != 1 {
		t.Errorf("trending series catalog = %+v", trending)
	}
	if search.Type != series || search.ID != searchCatalogID || len(search.Extra) != 1 ||
		search.Extra[0].Name != "search" || !search.Extra[0].IsRequired {
		t.Errorf("series search catalog = %+v", search)
	}
	for _, path := range []string{
		"/secret/catalog=us/manifest.json",
		"/secret/catalog/movie/streammate.popular.json",
		"/secret/catalog=au/download/" + testHash + "/1:2",
		"/secret/catalog=au/stream/unsupported/tt1.json",
		"/secret/catalog=au/catalog/anime/streammate.popular.json",
		"/secret/catalog=au/catalog/movie/streammate.unknown.json",
		"/secret/catalog=au/catalog/movie/streammate.popular/genre=Kids.json",
		"/secret/catalog=au/catalog/movie/streammate.popular/skip=-1.json",
		"/secret/catalog=au/catalog/movie/streammate.search.json",
		"/wrong/catalog=au/catalog/movie/streammate.unknown.json",
	} {
		request(t, handler, "GET", path, "", "", 404)
	}
	request(t, handler, "GET", "/wrong/catalog=au/manifest.json", "", "", 403)
	request(t, handler, "GET", "/wrong/catalog=au/catalog/movie/streammate.popular.json", "", "", 403)

	// Without a TMDB key the catalog install URL still works as a stream addon.
	bare := (&server{keys: configSet("secret", false)}).routes()
	manifest := decode[map[string]any](t, request(t, bare, "GET", "/secret/catalog=au/manifest.json", "", "", 200))
	if len(manifest["catalogs"].([]any)) != 0 {
		t.Errorf("manifest without TMDB key = %v", manifest)
	}
	request(t, bare, "GET", "/secret/catalog=au/catalog/movie/streammate.popular.json", "", "", 404)
}

func TestCatalogBrowse(t *testing.T) {
	handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/discover/movie": func(r *http.Request) (int, string) {
			want := "include_adult=false&language=en-US&page=2&release_date.lte=2025-06-15&sort_by=popularity.desc&with_genres=878&with_release_type=4%7C5%7C6"
			if r.URL.RawQuery != want {
				t.Errorf("popular query = %s", r.URL.RawQuery)
			}
			return 200, `{"results":[
				{"id":1,"title":"Kept","overview":"About","poster_path":"/p.jpg","backdrop_path":"/b.jpg","release_date":"2025-05-01"},
				{"id":2,"title":"Adult","adult":true},
				{"id":3,"title":"No IMDb"}]}`
		},
		"/discover/tv": func(r *http.Request) (int, string) {
			want := "first_air_date.lte=2025-06-15&include_adult=false&language=en-US&page=1&sort_by=popularity.desc&vote_count.gte=10&watch_region=AU&with_watch_monetization_types=flatrate%7Cfree%7Cads&with_watch_providers=8"
			if r.URL.RawQuery != want {
				t.Errorf("streaming query = %s", r.URL.RawQuery)
			}
			return 200, `{"results":[{"id":7,"name":"Show","first_air_date":"2030-01-01"}]}`
		},
		"/trending/movie/week": reply(`{"results":[
			{"id":10,"title":"Old","release_date":"2020-01-01"},
			{"id":11,"title":"Future","release_date":"2025-07-01"},
			{"id":12,"title":"In cinemas","release_date":"2025-06-01"},
			{"id":13,"title":"At home","release_date":"2025-03-01"},
			{"id":14,"title":"Broken"}]}`),
		"/movie/1":           movieDetails("tt0000001"),
		"/movie/3":           movieDetails(""),
		"/tv/7/external_ids": reply(`{"imdb_id":"tt0000007"}`),
		"/movie/10":          movieDetails("tt0000010"),
		"/movie/12":          movieDetails("tt0000012", release("2025-06-01", 3), release("2025-08-01", 4)),
		"/movie/13":          movieDetails("tt0000013", release("2025-03-01", 3), release("2025-05-01", 4)),
		"/movie/14":          func(*http.Request) (int, string) { return 500, "{}" },
	})
	path := "/secret/catalog=au/catalog/movie/streammate.popular/genre=Science%20Fiction&skip=20.json"
	popular := request(t, handler, "GET", path, "", "", 200)
	if got := popular.Header().Get("Cache-Control"); got != "public, max-age=86400, stale-if-error=604800" {
		t.Errorf("popular cache control = %q", got)
	}
	want := metaPreview{ID: "tt0000001", Type: movie, Name: "Kept", Description: "About", ReleaseInfo: "2025",
		Poster: "https://image.tmdb.org/t/p/w500/p.jpg", Background: "https://image.tmdb.org/t/p/w1280/b.jpg"}
	if metas := decode[catalogResponse](t, popular).Metas; len(metas) != 1 || metas[0] != want {
		t.Errorf("popular metas = %+v", metas)
	}
	request(t, handler, "GET", path, "", "", 200)
	if fake.count("/movie/1") != 1 || fake.count("/movie/2") != 0 {
		t.Errorf("lookups were not stored: %v", fake.calls)
	}
	if title, found, err := store.findTmdbTitle(t.Context(), movie, 1); !found || err != nil || title.ImdbCode != "tt0000001" {
		t.Errorf("stored title = %+v, %v, %v", title, found, err)
	}

	// Streaming rows trust TMDB's release filter, so no date check is applied.
	streaming := decode[catalogResponse](t, request(t, handler, "GET", "/secret/catalog=au/catalog/series/streammate.netflix.json", "", "", 200))
	if len(streaming.Metas) != 1 || streaming.Metas[0].ID != "tt0000007" {
		t.Errorf("streaming metas = %+v", streaming.Metas)
	}

	trending := request(t, handler, "GET", "/secret/catalog=au/catalog/movie/streammate.trending.json", "", "", 200)
	if got := trending.Header().Get("Cache-Control"); got != "" {
		t.Errorf("incomplete trending cache control = %q", got)
	}
	var ids []string
	for _, meta := range decode[catalogResponse](t, trending).Metas {
		ids = append(ids, meta.ID)
	}
	if strings.Join(ids, ",") != "tt0000010,tt0000013" || fake.count("/movie/11") != 0 {
		t.Errorf("trending ids = %v, calls = %v", ids, fake.calls)
	}

	empty := request(t, handler, "GET", "/secret/catalog=au/catalog/movie/streammate.popular/skip=10000.json", "", "", 200)
	if strings.TrimSpace(empty.Body.String()) != `{"metas":[]}` || empty.Header().Get("Cache-Control") != "" {
		t.Errorf("past last page = %s %v", empty.Body, empty.Header())
	}
}

func TestCatalogSearch(t *testing.T) {
	handler, fake, _ := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/search/movie": func(r *http.Request) (int, string) {
			switch query := r.URL.Query().Get("query"); query {
			case "tom hanks":
				return 200, `{"results":[{"id":1,"title":"Other"},{"id":2,"title":"Tom Hanks!"}]}`
			case "Face/Off & more":
				return 200, `{"results":[]}`
			default:
				t.Errorf("movie search query = %q", query)
				return 200, `{"results":[]}`
			}
		},
		"/search/person": func(r *http.Request) (int, string) {
			if r.URL.Query().Get("query") != "tom hanks" {
				return 200, `{"results":[]}`
			}
			return 200, `{"results":[{"id":31,"name":"Tom Hanks","profile_path":"/t.jpg","popularity":50,"known_for":[{"vote_count":20000}]}]}`
		},
		"/person/31/movie_credits": reply(`{
			"cast":[{"id":3,"title":"Less popular","popularity":10},{"id":4,"title":"Popular","popularity":30},{"id":5,"title":"Coming","popularity":90,"release_date":"2026-01-01"}],
			"crew":[{"id":3,"title":"Less popular","popularity":10}]}`),
		"/find/tt0000009": func(r *http.Request) (int, string) {
			if r.URL.Query().Get("external_source") != "imdb_id" {
				t.Errorf("find query = %v", r.URL.Query())
			}
			return 200, `{"movie_results":[],"tv_results":[{"id":9,"name":"Found"}]}`
		},
		"/movie/1":           movieDetails("tt0000001"),
		"/movie/2":           movieDetails("tt0000002"),
		"/movie/3":           movieDetails("tt0000003"),
		"/movie/4":           movieDetails("tt0000004"),
		"/tv/9/external_ids": reply(`{"imdb_id":"tt0000009"}`),
	})
	result := request(t, handler, "GET", "/secret/catalog=au/catalog/movie/streammate.search/search=tom+hanks.json", "", "", 200)
	var ids []string
	for _, meta := range decode[catalogResponse](t, result).Metas {
		ids = append(ids, meta.ID)
	}
	if strings.Join(ids, ",") != "tt0000002,tt0000004,tt0000003,tt0000001" || fake.count("/movie/5") != 0 {
		t.Errorf("search ids = %v, calls = %v", ids, fake.calls)
	}
	if result.Header().Get("Cache-Control") == "" {
		t.Error("search response was not cacheable")
	}
	request(t, handler, "GET", "/secret/catalog=au/catalog/movie/streammate.search/search=Face%2FOff%20%26%20more.json", "", "", 200)
	found := decode[catalogResponse](t, request(t, handler, "GET", "/secret/catalog=au/catalog/series/streammate.search/search=TT0000009.json", "", "", 200))
	if len(found.Metas) != 1 || found.Metas[0].ID != "tt0000009" || found.Metas[0].Type != series {
		t.Errorf("IMDb search = %+v", found.Metas)
	}
}

func TestTMDBClientUsesAPIKey(t *testing.T) {
	client := testUpstream(func(r *http.Request) (int, string) {
		if r.URL.Query().Get("api_key") != "v3key" || r.Header.Get("Authorization") != "" {
			t.Errorf("v3 request = %s %v", r.URL.Redacted(), r.Header)
		}
		return 200, `{"imdb_id":"tt0000042"}`
	})
	tmdb := newTMDBClient(client, testStore(t, ":memory:"), " v3key ")
	if title, err := tmdb.lookup(t.Context(), series, 42, false); err != nil || title.ImdbCode != "tt0000042" {
		t.Fatalf("lookup = %+v, %v", title, err)
	}
}
