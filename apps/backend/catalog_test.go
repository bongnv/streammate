package main

import (
	"database/sql"
	"fmt"
	"net/http"
	"path"
	"path/filepath"
	"reflect"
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
		date := parseTMDBDate(test.date)
		switch movieVerdict(date, catalogNow) {
		case releaseKeep:
			got = true
		case releaseCheck:
			got = movieOut(date, test.title, catalogNow)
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

// movieDetails serves a movie lookup named after the TMDB ID in its path.
func movieDetails(imdb string, releases ...string) func(*http.Request) (int, string) {
	return func(r *http.Request) (int, string) {
		if r.URL.Query().Get("append_to_response") != "release_dates" || r.URL.Query().Get("language") != tmdbLanguage {
			return 400, "{}"
		}
		results := ""
		if len(releases) > 0 {
			results = fmt.Sprintf(`{"iso_3166_1":"US","release_dates":[%s]}`, strings.Join(releases, ","))
		}
		id := path.Base(r.URL.Path)
		return 200, fmt.Sprintf(`{"id":%s,"imdb_id":%q,"title":"Movie %s","release_date":"2020-05-01","release_dates":{"results":[%s]}}`,
			id, imdb, id, results)
	}
}

// seriesDetails serves a series lookup named after the TMDB ID in its path.
func seriesDetails(imdb, first, last, status string) func(*http.Request) (int, string) {
	return func(r *http.Request) (int, string) {
		if r.URL.Query().Get("append_to_response") != "external_ids" || r.URL.Query().Get("language") != tmdbLanguage {
			return 400, "{}"
		}
		id := path.Base(r.URL.Path)
		return 200, fmt.Sprintf(`{"id":%s,"name":"Series %s","first_air_date":%q,"last_air_date":%q,"status":%q,"external_ids":{"imdb_id":%q}}`,
			id, id, first, last, status, imdb)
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
	}](t, request(t, handler, "GET", "/secret/c=au/manifest.json", "", "", 200))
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
		"/secret/c=us/manifest.json",
		"/secret/catalog=au/manifest.json",
		"/secret/q=8k/manifest.json",
		"/secret/q=1080p/manifest.json",
		"/secret/c=au&c=au/manifest.json",
		"/secret/c=au&x=1/manifest.json",
		"/secret/q=fhd/catalog/movie/streammate.popular.json",
		"/secret/q=fhd/meta/movie/tt0113277.json",
		"/secret/catalog/movie/streammate.popular.json",
		"/secret/c=au/download/" + testHash + "/1:2",
		"/secret/c=au/stream/unsupported/tt1.json",
		"/secret/c=au/catalog/anime/streammate.popular.json",
		"/secret/c=au/catalog/movie/streammate.unknown.json",
		"/secret/c=au/catalog/movie/streammate.popular/genre=Kids.json",
		"/secret/c=au/catalog/movie/streammate.popular/skip=-1.json",
		"/secret/c=au/catalog/movie/streammate.search.json",
		"/wrong/c=au/catalog/movie/streammate.unknown.json",
	} {
		request(t, handler, "GET", path, "", "", 404)
	}
	combined := decode[struct{ Catalogs []any }](t, request(t, handler, "GET", "/secret/q=fhd&c=au/manifest.json", "", "", 200))
	capped := decode[struct{ Catalogs []any }](t, request(t, handler, "GET", "/secret/q=fhd/manifest.json", "", "", 200))
	if len(combined.Catalogs) != 18 || len(capped.Catalogs) != 0 {
		t.Errorf("combined manifest has %d catalogs, capped manifest has %d", len(combined.Catalogs), len(capped.Catalogs))
	}
	request(t, handler, "GET", "/wrong/c=au/manifest.json", "", "", 403)
	request(t, handler, "GET", "/wrong/c=au/catalog/movie/streammate.popular.json", "", "", 403)
}

func TestCatalogBrowse(t *testing.T) {
	handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/discover/movie": func(r *http.Request) (int, string) {
			want := "include_adult=false&language=en-US&page=2&release_date.lte=2025-06-15&sort_by=popularity.desc&with_genres=878&with_release_type=4%7C5%7C6"
			if r.URL.RawQuery != want {
				t.Errorf("popular query = %s", r.URL.RawQuery)
			}
			return 200, `{"results":[
				{"id":1,"title":"Kept","overview":"About","poster_path":"/p.jpg","backdrop_path":"/b.jpg","release_date":"2025-05-01",
				 "genre_ids":[878,"bad",99999,18],"vote_average":8.437,"vote_count":99},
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
		"/movie/1":  reply(`{"id":1,"imdb_id":"tt0000001","title":"Kept","runtime":169}`),
		"/movie/3":  movieDetails(""),
		"/tv/7":     seriesDetails("tt0000007", "2030-01-01", "", "In Production"),
		"/movie/10": movieDetails("tt0000010"),
		"/movie/12": movieDetails("tt0000012", release("2025-06-01", 3), release("2025-08-01", 4)),
		"/movie/13": movieDetails("tt0000013", release("2025-03-01", 3), release("2025-05-01", 4)),
		"/movie/14": func(*http.Request) (int, string) { return 500, "{}" },
	})
	path := "/secret/c=au/catalog/movie/streammate.popular/genre=Science%20Fiction&skip=20.json"
	popular := request(t, handler, "GET", path, "", "", 200)
	if got := popular.Header().Get("Cache-Control"); got != "public, max-age=86400, stale-if-error=604800" {
		t.Errorf("popular cache control = %q", got)
	}
	want := metaPreview{
		ID: "tt0000001", ImdbID: "tt0000001", Type: movie, Name: "Kept", Description: "About",
		ReleaseInfo: "2025", Released: "2025-05-01T00:00:00Z",
		Genres: []string{"Science Fiction", "Drama"}, ImdbRating: "8.4", Runtime: "169 min",
		Poster: "https://image.tmdb.org/t/p/w500/p.jpg", Background: "https://image.tmdb.org/t/p/w1280/b.jpg",
	}
	repeat := request(t, handler, "GET", path, "", "", 200)
	for _, response := range []catalogResponse{decode[catalogResponse](t, popular), decode[catalogResponse](t, repeat)} {
		if !reflect.DeepEqual(response.Metas, []metaPreview{want}) {
			t.Errorf("popular metas = %+v", response.Metas)
		}
	}
	if fake.count("/discover/movie") != 2 || fake.count("/movie/1") != 1 || fake.count("/movie/2") != 0 {
		t.Errorf("lookups were not stored: %v", fake.calls)
	}
	if title, found, err := store.findTmdbTitle(t.Context(), movie, 1); !found || err != nil || title.ImdbCode != "tt0000001" {
		t.Errorf("stored title = %+v, %v, %v", title, found, err)
	}

	// Streaming rows trust TMDB's release filter, so no date check is applied.
	streaming := decode[catalogResponse](t, request(t, handler, "GET", "/secret/c=au/catalog/series/streammate.netflix.json", "", "", 200))
	if len(streaming.Metas) != 1 || streaming.Metas[0].ID != "tt0000007" {
		t.Errorf("streaming metas = %+v", streaming.Metas)
	}

	trending := request(t, handler, "GET", "/secret/c=au/catalog/movie/streammate.trending.json", "", "", 200)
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

	empty := request(t, handler, "GET", "/secret/c=au/catalog/movie/streammate.popular/skip=10000.json", "", "", 200)
	if strings.TrimSpace(empty.Body.String()) != `{"metas":[]}` || empty.Header().Get("Cache-Control") != "" {
		t.Errorf("past last page = %s %v", empty.Body, empty.Header())
	}
}

func TestCatalogOptionalPreviewFields(t *testing.T) {
	handler, fake, _ := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/discover/movie": reply(`{"results":[
			{"id":1,"title":"Missing","vote_count":2},
			{"id":2,"title":"Unrated","vote_average":7,"vote_count":0},
			{"id":3,"title":"Malformed","vote_average":"bad","vote_count":1,"genre_ids":"bad","release_date":"soon"},
			{"id":4,"title":"Out of range","vote_average":11,"vote_count":2,"genre_ids":[99999]},
			{"id":5,"title":"Bad count","vote_average":8,"vote_count":"bad"}]}`),
		"/movie/1": movieDetails("tt0000001"),
		"/movie/2": reply(`{"id":2,"imdb_id":"tt0000002","title":"Unrated","runtime":0}`),
		"/movie/3": reply(`{"id":3,"imdb_id":"tt0000003","title":"Malformed","runtime":"bad"}`),
		"/movie/4": movieDetails("tt0000004"),
		"/movie/5": movieDetails("tt0000005"),
	})
	resp := request(t, handler, "GET", "/secret/c=au/catalog/movie/streammate.popular.json", "", "", 200)
	metas := decode[struct {
		Metas []map[string]any `json:"metas"`
	}](t, resp).Metas
	if len(metas) != 5 {
		t.Fatalf("optional fields dropped titles: %v", metas)
	}
	for i, meta := range metas {
		id := fmt.Sprintf("tt%07d", i+1)
		if meta["imdb_id"] != id || meta["id"] != id || fake.count(fmt.Sprintf("/movie/%d", i+1)) != 1 {
			t.Errorf("preview %d = %v, calls = %v", i, meta, fake.calls)
		}
		for _, key := range []string{"imdbRating", "genres", "released", "status", "runtime"} {
			if _, ok := meta[key]; ok {
				t.Errorf("unexpected %s in %v", key, meta)
			}
		}
	}
}

func TestCatalogRuntimeFromMovieDetails(t *testing.T) {
	handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/discover/movie": reply(`{"results":[{"id":10,"title":"Heat","release_date":"1995-12-15"}]}`),
		"/find/tt0113277": findReply(`{"id":10}`, ""),
		"/movie/10":       reply(movieDetailsBody),
	})
	// A settled movie cached before the migration must not trigger another lookup.
	title := tmdbTitle{Kind: movie, TmdbID: 10, ImdbCode: "tt0113277", Title: "Heat", CheckedAt: 1,
		HasReleaseData: true, HomeRelease: sql.NullInt64{Int64: 2, Valid: true}}
	if err := store.saveTmdbTitle(t.Context(), title); err != nil {
		t.Fatal(err)
	}
	preview := func() metaPreview {
		t.Helper()
		rec := request(t, handler, "GET", "/secret/c=au/catalog/movie/streammate.popular.json", "", "", 200)
		metas := decode[catalogResponse](t, rec).Metas
		if len(metas) != 1 {
			t.Fatalf("previews = %+v", metas)
		}
		return metas[0]
	}
	if got := preview().Runtime; got != "" || fake.count("/movie/10") != 0 {
		t.Fatalf("before details: runtime = %q, calls = %v", got, fake.calls)
	}
	request(t, handler, "GET", "/secret/c=au/meta/movie/tt0113277.json", "", "", 200)
	if got := preview().Runtime; got != "170 min" || fake.count("/movie/10") != 1 || fake.count("/find/tt0113277") != 1 {
		t.Errorf("after details: runtime = %q, calls = %v", got, fake.calls)
	}
	title.RuntimeMinutes = 170
	if saved, _, err := store.findTmdbTitle(t.Context(), movie, 10); err != nil || saved != title {
		t.Errorf("stored movie = %+v, %v, want %+v", saved, err, title)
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
			return 200, `{"movie_results":[],"tv_results":[{"id":9,"name":"Found","first_air_date":"1999-10-20","genre_ids":[10765,28,18],"vote_count":42,"vote_average":8}]}`
		},
		"/movie/1": movieDetails("tt0000001"),
		"/movie/2": movieDetails("tt0000002"),
		"/movie/3": movieDetails("tt0000003"),
		"/movie/4": movieDetails("tt0000004"),
		"/tv/9": reply(`{"id":9,"name":"Found","first_air_date":"1999-10-20","status":"Returning Series",
			"episode_run_time":[0,"bad",47,60],"external_ids":{"imdb_id":"tt0000009"}}`),
	})
	result := request(t, handler, "GET", "/secret/c=au/catalog/movie/streammate.search/search=tom+hanks.json", "", "", 200)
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
	request(t, handler, "GET", "/secret/c=au/catalog/movie/streammate.search/search=Face%2FOff%20%26%20more.json", "", "", 200)
	found := decode[catalogResponse](t, request(t, handler, "GET", "/secret/c=au/catalog/series/streammate.search/search=TT0000009.json", "", "", 200))
	want := metaPreview{ID: "tt0000009", ImdbID: "tt0000009", Type: series, Name: "Found", ReleaseInfo: "1999–",
		Released: "1999-10-20T00:00:00Z", Status: "Returning Series", Genres: []string{"Sci-Fi & Fantasy", "Drama"}, ImdbRating: "8.0", Runtime: "47 min"}
	if len(found.Metas) != 1 || !reflect.DeepEqual(found.Metas[0], want) || fake.count("/tv/9") != 1 {
		t.Errorf("IMDb search = %+v", found.Metas)
	}
}

func TestTMDBClientUsesAPIKey(t *testing.T) {
	client := testUpstream(func(r *http.Request) (int, string) {
		if r.URL.Query().Get("api_key") != "v3key" || r.Header.Get("Authorization") != "" {
			t.Errorf("v3 request = %s %v", r.URL.Redacted(), r.Header)
		}
		return 200, `{"id":42,"name":"Old Show","status":"Ended","first_air_date":"2001-01-01","last_air_date":"2004-01-01","external_ids":{"imdb_id":"tt0000042"}}`
	})
	tmdb := newTMDBClient(client, testStore(t, ":memory:"), " v3key ")
	if title, err := tmdb.lookup(t.Context(), series, 42, false); err != nil || title.ImdbCode != "tt0000042" || title.Title != "Old Show" ||
		title.Status != "Ended" || title.FirstYear != (sql.NullInt64{Int64: 2001, Valid: true}) || title.LastYear != (sql.NullInt64{Int64: 2004, Valid: true}) {
		t.Fatalf("lookup = %+v, %v", title, err)
	}
}

func TestTitleStale(t *testing.T) {
	day := 24 * time.Hour
	home := sql.NullInt64{Int64: catalogNow.Add(-day).UnixMilli(), Valid: true}
	for _, test := range []struct {
		name        string
		title       tmdbTitle
		age         time.Duration
		needRelease bool
		want        bool
	}{
		{"series stored before title", tmdbTitle{Kind: series, ImdbCode: "tt1", Status: "Ended"}, 0, false, true},
		{"movie stored before title", tmdbTitle{Kind: movie, ImdbCode: "tt1", HomeRelease: home}, 0, false, true},
		{"series stored before status", tmdbTitle{Title: "T", Kind: series, ImdbCode: "tt1"}, 0, false, true},
		{"airing series this week", tmdbTitle{Title: "T", Kind: series, ImdbCode: "tt1", Status: "Returning Series"}, 7*day - time.Millisecond, false, false},
		{"airing series after a week", tmdbTitle{Title: "T", Kind: series, ImdbCode: "tt1", Status: "Returning Series"}, 7 * day, false, true},
		{"series without IMDb this week", tmdbTitle{Title: "T", Kind: series, Status: "Ended"}, 7*day - time.Millisecond, false, false},
		{"series without IMDb after a week", tmdbTitle{Title: "T", Kind: series, Status: "Ended"}, 7 * day, false, true},
		{"ended series within 90 days", tmdbTitle{Title: "T", Kind: series, ImdbCode: "tt1", Status: "Ended"}, 90*day - time.Millisecond, false, false},
		{"ended series after 90 days", tmdbTitle{Title: "T", Kind: series, ImdbCode: "tt1", Status: "Ended"}, 90 * day, false, true},
		{"canceled series within 90 days", tmdbTitle{Title: "T", Kind: series, ImdbCode: "tt1", Status: "Canceled"}, 89 * day, false, false},
		{"movie without IMDb after a day", tmdbTitle{Title: "T", Kind: movie}, day, false, true},
		{"movie without IMDb within a day", tmdbTitle{Title: "T", Kind: movie}, day - time.Millisecond, false, false},
		{"movie with IMDb", tmdbTitle{Title: "T", Kind: movie, ImdbCode: "tt1"}, 365 * day, false, false},
		{"movie awaiting home release", tmdbTitle{Title: "T", Kind: movie, ImdbCode: "tt1"}, day, true, true},
		{"movie out at home", tmdbTitle{Title: "T", Kind: movie, ImdbCode: "tt1", HomeRelease: home}, day, true, false},
	} {
		test.title.CheckedAt = catalogNow.Add(-test.age).UnixMilli()
		tmdb := &tmdbClient{}
		if got := tmdb.stale(test.title, test.needRelease, catalogNow); got != test.want {
			t.Errorf("%s: stale = %v, want %v", test.name, got, test.want)
		}
	}
}

func TestSeriesReleaseInfoRefresh(t *testing.T) {
	down := false
	details := seriesDetails("tt0000007", "2008-01-20", "2013-09-29", "Ended")
	handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/search/tv":     reply(`{"results":[{"id":7,"name":"Long Show","first_air_date":"2008-01-20"}]}`),
		"/search/person": reply(`{"results":[]}`),
		"/tv/7": func(r *http.Request) (int, string) {
			if down {
				return 500, "{}"
			}
			return details(r)
		},
	})
	var cacheControl string
	search := func() string {
		t.Helper()
		result := request(t, handler, "GET", "/secret/c=au/catalog/series/streammate.search/search=long+show.json", "", "", 200)
		cacheControl = result.Header().Get("Cache-Control")
		metas := decode[catalogResponse](t, result).Metas
		if len(metas) != 1 || metas[0].ID != "tt0000007" || metas[0].Status != "Ended" {
			t.Fatalf("search metas = %+v", metas)
		}
		return metas[0].ReleaseInfo
	}
	save := func(title tmdbTitle) {
		t.Helper()
		if err := store.saveTmdbTitle(t.Context(), title); err != nil {
			t.Fatal(err)
		}
	}

	// A row stored before titles and release info existed is refreshed on its next appearance.
	save(tmdbTitle{Kind: series, TmdbID: 7, ImdbCode: "tt0000007", CheckedAt: catalogNow.UnixMilli()})
	if got := search(); got != "2008–2013" || fake.count("/tv/7") != 1 {
		t.Errorf("legacy row release info = %q, calls = %v", got, fake.calls)
	}
	if got := search(); got != "2008–2013" || fake.count("/tv/7") != 1 {
		t.Errorf("fresh row release info = %q, calls = %v", got, fake.calls)
	}

	// Ended series wait 90 days before the next refresh.
	// The stored years differ from TMDB's so a refresh shows in the result.
	stale := tmdbTitle{Kind: series, TmdbID: 7, ImdbCode: "tt0000007", Title: "Long Show", Status: "Ended",
		FirstYear: sql.NullInt64{Int64: 2008, Valid: true}}
	stale.CheckedAt = catalogNow.Add(-89 * 24 * time.Hour).UnixMilli()
	save(stale)
	if got := search(); got != "2008" || fake.count("/tv/7") != 1 {
		t.Errorf("ended row within 90 days = %q, calls = %v", got, fake.calls)
	}
	stale.CheckedAt = catalogNow.Add(-90 * 24 * time.Hour).UnixMilli()
	save(stale)
	if got := search(); got != "2008–2013" || fake.count("/tv/7") != 2 {
		t.Errorf("ended row after 90 days = %q, calls = %v", got, fake.calls)
	}

	// A failed refresh keeps the stored series but leaves the response uncached.
	save(stale)
	down = true
	if got := search(); got != "2008" || cacheControl != "" || fake.count("/tv/7") != 3 {
		t.Errorf("failed refresh = %q, cache control = %q, calls = %v", got, cacheControl, fake.calls)
	}
}

func TestStorageAddsTitleColumns(t *testing.T) {
	file := filepath.Join(t.TempDir(), "titles.db")
	old, err := sql.Open("sqlite", file)
	if err != nil {
		t.Fatal(err)
	}
	_, err = old.Exec(`
		CREATE TABLE tmdb_title (
			kind TEXT NOT NULL, tmdb_id INTEGER NOT NULL, imdb_code TEXT NOT NULL, has_release_data INTEGER NOT NULL,
			first_release_at INTEGER, home_release_at INTEGER, checked_at INTEGER NOT NULL, PRIMARY KEY (kind, tmdb_id)
		);
		INSERT INTO tmdb_title VALUES ('series', 7, 'tt0000007', 0, NULL, NULL, 1700000000000);
	`)
	old.Close()
	if err != nil {
		t.Fatal(err)
	}
	store := testStore(t, file)
	title, found, err := store.findTmdbTitle(t.Context(), series, 7)
	if !found || err != nil || title.ImdbCode != "tt0000007" || title.Title != "" || title.Status != "" ||
		title.FirstYear.Valid || title.LastYear.Valid || title.HasNextEpisode.Valid || title.RuntimeMinutes != 0 {
		t.Fatalf("old row = %+v, %v, %v", title, found, err)
	}
	if byImdb, found, err := store.findTmdbTitleByImdb(t.Context(), series, "tt0000007"); !found || err != nil || byImdb != title {
		t.Fatalf("old row by IMDb = %+v, %v, %v", byImdb, found, err)
	}
	title.RuntimeMinutes = 47
	title.Title = "Long Show"
	title.Status = "Returning Series"
	title.FirstYear = sql.NullInt64{Int64: 1999, Valid: true}
	title.LastYear = sql.NullInt64{Int64: 1999, Valid: true}
	title.HasNextEpisode = sql.NullBool{Valid: true}
	if err := store.saveTmdbTitle(t.Context(), title); err != nil {
		t.Fatal(err)
	}
	// Simulate a database opened by the version that stored the full air date.
	// Adding this column also verifies that startup no longer creates it.
	if _, err := store.db.Exec(`ALTER TABLE tmdb_title ADD COLUMN last_air_at INTEGER`); err != nil {
		t.Fatal(err)
	}
	store.db.Close()
	reopened := testStore(t, file)
	if saved, _, err := reopened.findTmdbTitle(t.Context(), series, 7); err != nil || saved != title {
		t.Errorf("saved row = %+v, %v, want %+v", saved, err, title)
	}
}

func TestStorageFindsTitleByImdb(t *testing.T) {
	store := testStore(t, ":memory:")
	for _, title := range []tmdbTitle{
		{Kind: series, TmdbID: 1, ImdbCode: "tt0000001", Title: "Old Duplicate", CheckedAt: 1},
		{Kind: series, TmdbID: 2, ImdbCode: "tt0000001", Title: "New Duplicate", CheckedAt: 2},
		{Kind: movie, TmdbID: 3, ImdbCode: "tt0000001", Title: "Movie", CheckedAt: 3},
		{Kind: movie, TmdbID: 4, Title: "No IMDb", CheckedAt: 4},
	} {
		if err := store.saveTmdbTitle(t.Context(), title); err != nil {
			t.Fatal(err)
		}
	}
	if got, found, err := store.findTmdbTitleByImdb(t.Context(), series, "tt0000001"); !found || err != nil || got.TmdbID != 2 {
		t.Errorf("duplicate series = %+v, %v, %v", got, found, err)
	}
	if got, found, err := store.findTmdbTitleByImdb(t.Context(), movie, "tt0000001"); !found || err != nil || got.TmdbID != 3 {
		t.Errorf("movie = %+v, %v, %v", got, found, err)
	}
	if got, found, err := store.findTmdbTitleByImdb(t.Context(), movie, ""); found || err != nil {
		t.Errorf("empty IMDb code = %+v, %v, %v", got, found, err)
	}
}
