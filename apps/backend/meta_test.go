package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
)

func findReply(movies, series string) func(*http.Request) (int, string) {
	return func(r *http.Request) (int, string) {
		if r.URL.Query().Get("external_source") != "imdb_id" || r.URL.Query().Get("language") != tmdbLanguage {
			return 400, "{}"
		}
		return 200, fmt.Sprintf(`{"movie_results":[%s],"tv_results":[%s]}`, movies, series)
	}
}

const movieDetailsBody = `{
	"id": 10, "imdb_id": "tt0113277", "title": "Heat", "overview": "A heist.", "poster_path": "/p.jpg", "backdrop_path": "/b.jpg",
	"original_language": "en", "release_date": "1995-12-15", "status": "Released", "runtime": 170, "vote_average": 7.94, "vote_count": 7000,
	"genres": [{"name": "Crime"}, {"name": "Drama"}],
	"production_countries": [{"name": "United States of America"}, {"name": "Canada"}],
	"credits": {
		"cast": [
			{"id": 1, "name": "Al Pacino", "character": "Vincent Hanna", "profile_path": "/al.jpg"},
			{"id": 2, "name": "Robert De Niro", "character": "Neil McCauley"}
		],
		"crew": [
			{"id": 3, "name": "Michael Mann", "job": "Director", "profile_path": "/mm.jpg"},
			{"id": 3, "name": "Michael Mann", "job": "Writer"},
			{"id": 3, "name": "Michael Mann", "job": "Producer"},
			{"id": 4, "name": "Script Writer", "job": "Screenplay"},
			{"id": 5, "name": "Editor", "job": "Editor"}
		]
	},
	"videos": {"results": [
		{"key": "fr", "name": "Bande annonce", "site": "YouTube", "type": "Trailer", "iso_639_1": null},
		{"key": "teaser", "name": "Teaser", "site": "YouTube", "type": "Teaser", "iso_639_1": "en"},
		{"key": "vimeo", "name": "Vimeo", "site": "Vimeo", "type": "Trailer", "iso_639_1": "en"},
		{"key": "en", "name": "Official Trailer", "site": "YouTube", "type": "Trailer", "iso_639_1": "en"}
	]},
	"images": {"logos": [
		{"file_path": "/none.png", "iso_639_1": null, "vote_average": 9},
		{"file_path": "/en-low.png", "iso_639_1": "en", "vote_average": 2},
		{"file_path": "/en-high.png", "iso_639_1": "en", "vote_average": 5}
	]},
	"release_dates": {"results": [
		{"iso_3166_1": "US", "release_dates": [{"certification": "R"}]},
		{"iso_3166_1": "AU", "release_dates": [{"certification": ""}, {"certification": "M"}]}
	]}
}`

func TestMetaMovie(t *testing.T) {
	handler, fake, _ := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/find/tt0113277": findReply(`{"id":10}`, ""),
		"/movie/10": func(r *http.Request) (int, string) {
			query := r.URL.Query()
			if query.Get("append_to_response") != "credits,videos,images,release_dates" ||
				query.Get("include_image_language") != "en,null" || query.Get("include_video_language") != "en,null" ||
				query.Get("language") != tmdbLanguage {
				t.Errorf("movie details query = %v", query)
			}
			return 200, movieDetailsBody
		},
	})
	rec := request(t, handler, "GET", "/secret/c=au/meta/movie/tt0113277.json", "", "", 200)
	if got := rec.Header().Get("Cache-Control"); got != "public, max-age=86400, stale-if-error=604800" {
		t.Errorf("Cache-Control = %q", got)
	}
	meta := decode[struct{ Meta metaDetail }](t, rec).Meta
	want := metaDetail{
		ID: "tt0113277", ImdbID: "tt0113277", Type: movie, Name: "Heat", Language: "en",
		Poster: tmdbImageURL + "w500/p.jpg", Background: tmdbImageURL + "w1280/b.jpg", Logo: tmdbImageURL + "w500/en-high.png",
		Description: "A heist.", ReleaseInfo: "1995", Released: "1995-12-15T00:00:00Z", Status: "Released",
		Runtime: "170 min", Genres: []string{"Crime", "Drama"}, ImdbRating: "7.9", Country: "United States of America, Canada",
		Director: []string{"Michael Mann"}, Writer: []string{"Michael Mann", "Script Writer"},
		Cast: []string{"Al Pacino", "Robert De Niro"},
		Trailers: []metaTrailer{
			{Source: "en", Type: "Trailer", Name: "Official Trailer"},
			{Source: "fr", Type: "Trailer", Name: "Bande annonce"},
		},
		BehaviorHints: metaBehaviorHints{DefaultVideoID: "tt0113277"},
		AppExtras: metaExtras{
			Cast: []metaPerson{
				{Name: "Al Pacino", Character: "Vincent Hanna", Photo: tmdbImageURL + "w185/al.jpg", TmdbID: 1},
				{Name: "Robert De Niro", Character: "Neil McCauley", TmdbID: 2},
			},
			Directors:     []metaPerson{{Name: "Michael Mann", Character: "Director", Photo: tmdbImageURL + "w185/mm.jpg", TmdbID: 3}},
			Writers:       []metaPerson{{Name: "Michael Mann", Character: "Writer", TmdbID: 3}, {Name: "Script Writer", Character: "Writer", TmdbID: 4}},
			Certification: "M",
		},
	}
	if got, _ := json.Marshal(meta); string(got) != string(must(json.Marshal(want))) {
		t.Errorf("movie meta =\n%s\nwant\n%s", got, must(json.Marshal(want)))
	}
	raw := decode[map[string]map[string]any](t, request(t, handler, "GET", "/secret/c=au/meta/movie/tt0113277.json", "", "", 200))
	if raw["meta"]["language"] != "en" || raw["meta"]["imdb_id"] != "tt0113277" {
		t.Errorf("movie language = %v, imdb_id = %v", raw["meta"]["language"], raw["meta"]["imdb_id"])
	}
	if _, present := raw["meta"]["app_extras"].(map[string]any)["seasonPosters"]; present {
		t.Error("movie should not include season posters")
	}
	if hints := raw["meta"]["behaviorHints"].(map[string]any); hints["hasScheduledVideos"] != false {
		t.Errorf("movie behaviorHints = %v", hints)
	}
	if fake.count("/movie/10") != 2 || fake.count("/find/tt0113277") != 1 {
		t.Errorf("expected one ID lookup and two movie fetches, got %v", fake.calls)
	}
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func TestMetaOptionalLanguage(t *testing.T) {
	for _, tc := range []struct {
		name, body string
	}{
		{"missing", `{"id":10}`},
		{"null", `{"id":10,"original_language":null}`},
		{"wrong type", `{"id":10,"original_language":42}`},
		{"unknown code", `{"id":10,"original_language":"zz"}`},
		{"locale", `{"id":10,"original_language":"en-US"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler, _, _ := catalogServer(t, map[string]func(*http.Request) (int, string){
				"/find/tt0113277": findReply(`{"id":10}`, ""),
				"/movie/10":       reply(tc.body),
			})
			rec := request(t, handler, "GET", "/secret/c=au/meta/movie/tt0113277.json", "", "", 200)
			meta := decode[map[string]map[string]any](t, rec)["meta"]
			if _, present := meta["language"]; present || meta["imdb_id"] != "tt0113277" {
				t.Errorf("expected requested IMDb ID and no language, got %v", meta)
			}
		})
	}
}

func TestMetaSeries(t *testing.T) {
	// Seasons 0 to 21 need two season requests. Season 21 is missing from TMDB's reply.
	seasons := []string{}
	for n := 0; n <= 21; n++ {
		seasons = append(seasons, fmt.Sprintf(`{"season_number":%d}`, n))
	}
	seasons[0] = `{"season_number":0,"poster_path":"/specials.jpg"}`
	seasons[1] = `{"season_number":1,"poster_path":null}`
	seasons[2] = `{"season_number":2,"poster_path":42}`
	seasons[3] = `{"season_number":3,"poster_path":"not a path"}`
	seasons[20] = `{"season_number":20,"poster_path":"/season20.jpg"}`
	cast := []string{}
	for n := 1; n <= 25; n++ {
		cast = append(cast, fmt.Sprintf(`{"id":%d,"name":"Actor %d","character":"Role %d"}`, 100+n, n, n))
	}
	details := fmt.Sprintf(`{
		"id": 20, "external_ids": {"imdb_id":"tt0903747"}, "name": "Long Show", "first_air_date": "2008-01-20", "last_air_date": "2013-09-29", "status": "Ended", "next_episode_to_air": null,
		"original_language": "ko", "episode_run_time": [47, 60], "vote_count": 0, "vote_average": 0,
		"created_by": [{"id": 9, "name": "Show Creator", "profile_path": "/c.jpg"}],
		"seasons": [%s],
		"credits": {"cast": [%s], "crew": [{"id": 9, "name": "Show Creator", "job": "Writer"}]},
		"content_ratings": {"results": [{"iso_3166_1": "US", "rating": "TV-MA"}, {"iso_3166_1": "AU", "rating": "MA15+"}]}
	}`, strings.Join(seasons, ","), strings.Join(cast, ","))
	var (
		mu      sync.Mutex
		batches [][]string
	)
	handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/find/tt0903747": findReply(`{"id":99}`, `{"id":20}`),
		"/tv/20": func(r *http.Request) (int, string) {
			appends := strings.Split(r.URL.Query().Get("append_to_response"), ",")
			if appends[0] == "credits" {
				want := []string{"credits", "videos", "images", "content_ratings"}
				if len(batches) > 0 {
					want = append(want, "external_ids")
				}
				if !slices.Equal(appends, want) {
					t.Errorf("series details appends = %v", appends)
				}
				return 200, details
			}
			fake := map[string]any{"id": 20}
			for _, key := range appends {
				var n int
				fmt.Sscanf(key, "season/%d", &n)
				if n == 21 {
					continue
				}
				episodes := []map[string]any{
					{"season_number": n, "episode_number": 2, "name": "", "air_date": "2010-01-02"},
					{"season_number": n, "episode_number": 1, "name": fmt.Sprintf("S%d E1", n), "overview": "First.",
						"still_path": "/s.jpg", "air_date": "2010-01-01", "runtime": 45},
				}
				if n == 20 {
					episodes = []map[string]any{
						{"season_number": 20, "episode_number": 1, "name": "Aired today", "air_date": "2025-06-15"},
						{"season_number": 20, "episode_number": 2, "name": "Upcoming", "air_date": "2025-06-16"},
						{"season_number": 20, "episode_number": 3, "name": "Unscheduled"},
					}
				}
				fake[key] = map[string]any{"episodes": episodes}
			}
			mu.Lock()
			batches = append(batches, appends)
			mu.Unlock()
			return 200, string(must(json.Marshal(fake)))
		},
	})
	meta := decode[struct{ Meta metaDetail }](t, request(t, handler, "GET", "/secret/c=au/meta/series/tt0903747.json", "", "", 200)).Meta
	if fake.count("/tv/20") != 3 || len(batches) != 2 || len(batches[0])+len(batches[1]) != 22 {
		t.Fatalf("series requests = %d, season batches = %v", fake.count("/tv/20"), batches)
	}
	if meta.ImdbID != "tt0903747" || meta.Language != "ko" {
		t.Errorf("series imdb_id = %q, language = %q", meta.ImdbID, meta.Language)
	}
	if meta.ID != "tt0903747" || meta.Type != series || meta.Name != "Long Show" || meta.ReleaseInfo != "2008–2013" ||
		meta.Released != "2008-01-20T00:00:00Z" || meta.Status != "Ended" || meta.Runtime != "47 min" || meta.ImdbRating != "" ||
		meta.BehaviorHints != (metaBehaviorHints{HasScheduledVideos: true}) || meta.AppExtras.Certification != "MA15+" {
		t.Errorf("series meta = %+v", meta)
	}
	// Opening the details refreshes the title and years that catalog previews and keyword searches use.
	stored, found, err := store.findTmdbTitle(t.Context(), series, 20)
	if !found || err != nil || stored.ImdbCode != "tt0903747" || stored.Title != "Long Show" || stored.Status != "Ended" || stored.RuntimeMinutes != 47 ||
		stored.FirstYear != (sql.NullInt64{Int64: 2008, Valid: true}) || stored.LastYear != (sql.NullInt64{Int64: 2013, Valid: true}) ||
		stored.HasNextEpisode != (sql.NullBool{Valid: true}) || stored.CheckedAt != catalogNow.UnixMilli() {
		t.Errorf("stored series = %+v, %v, %v", stored, found, err)
	}
	if !slices.Equal(meta.Writer, []string{"Show Creator"}) || len(meta.Cast) != metaCastLimit || meta.Cast[0] != "Actor 1" {
		t.Errorf("series writer = %v, cast = %v", meta.Writer, meta.Cast)
	}
	extras := meta.AppExtras
	if len(extras.Cast) != metaCastLimit+1 ||
		extras.Cast[0] != (metaPerson{Name: "Show Creator", Character: "Creator", Photo: tmdbImageURL + "w185/c.jpg", TmdbID: 9}) ||
		extras.Cast[1] != (metaPerson{Name: "Actor 1", Character: "Role 1", TmdbID: 101}) ||
		len(extras.Directors) != 0 || len(extras.Writers) != 1 {
		t.Errorf("series app_extras = %+v", extras)
	}
	// 20 seasons with two episodes, plus three in season 20.
	if len(meta.Videos) != 43 {
		t.Fatalf("series has %d videos", len(meta.Videos))
	}
	special, second := meta.Videos[0], meta.Videos[1]
	if special != (metaVideo{ID: "tt0903747:0:1", Title: "S0 E1", Season: 0, Episode: 1, Overview: "First.",
		Thumbnail: tmdbImageURL + "w300/s.jpg", Released: "2010-01-01T00:00:00Z", Runtime: "45 min", Available: true}) {
		t.Errorf("first video = %+v", special)
	}
	if second != (metaVideo{ID: "tt0903747:0:2", Title: "Episode 2", Season: 0, Episode: 2, Released: "2010-01-02T00:00:00Z", Available: true}) {
		t.Errorf("second video = %+v", second)
	}
	last := meta.Videos[40:]
	if last[0].ID != "tt0903747:20:1" || !last[0].Available || last[1].Available || last[2].Available || last[2].Released != "" {
		t.Errorf("season 20 videos = %+v", last)
	}
	raw := decode[map[string]map[string]any](t, request(t, handler, "GET", "/secret/c=au/meta/series/tt0903747.json", "", "", 200))
	if fake.count("/find/tt0903747") != 1 || fake.count("/tv/20") != 6 {
		t.Errorf("expected one ID lookup and two full series fetches, got %v", fake.calls)
	}
	posters, _ := raw["meta"]["app_extras"].(map[string]any)["seasonPosters"].(map[string]any)
	wantPosters := map[string]any{"0": tmdbImageURL + "w342/specials.jpg", "20": tmdbImageURL + "w342/season20.jpg"}
	if !maps.Equal(posters, wantPosters) {
		t.Errorf("seasonPosters = %v, want %v", posters, wantPosters)
	}
	if video := raw["meta"]["videos"].([]any)[42].(map[string]any); video["available"] != false {
		t.Errorf("unscheduled video JSON = %v", video)
	}
}

func TestMetaMappingsSurviveRestart(t *testing.T) {
	file := filepath.Join(t.TempDir(), "titles.db")
	fake := &fakeTMDB{t: t, calls: map[string]int{}, routes: map[string]func(*http.Request) (int, string){
		"/find/tt0113277": findReply(`{"id":10}`, ""),
		"/movie/10":       reply(movieDetailsBody),
		"/tv/19":          reply(`{"id":19,"external_ids":{"imdb_id":"tt0000019"}}`),
		"/find/tt0903747": findReply("", `{"id":20}`),
		"/tv/20":          reply(`{"id":20,"name":"Show","external_ids":{"imdb_id":"tt0903747"}}`),
	}}
	for run := range 2 {
		store := testStore(t, file)
		if run == 0 {
			// The movie is new. The series has a stale mapping to repair.
			if err := store.saveTmdbTitle(t.Context(), tmdbTitle{Kind: series, TmdbID: 19, ImdbCode: "tt0903747"}); err != nil {
				t.Fatal(err)
			}
		}
		client := newTMDBClient(testUpstream(fake.serve), store, "v4.token")
		for kind, code := range map[string]string{movie: "tt0113277", series: "tt0903747"} {
			if d, _, err := client.details(t.Context(), kind, code); err != nil || d == nil {
				t.Fatalf("run %d: %s details failed: %v", run, kind, err)
			}
		}
		if err := store.db.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if fake.count("/find/tt0113277") != 1 || fake.count("/find/tt0903747") != 1 || fake.count("/tv/19") != 1 ||
		fake.count("/movie/10") != 2 || fake.count("/tv/20") != 2 {
		t.Errorf("expected only fresh detail requests after restart: %v", fake.calls)
	}
}

func TestMetaStoredMapping(t *testing.T) {
	for _, tc := range []struct {
		name                 string
		status               int
		body                 string
		wantStatus, wantFind int
	}{
		{"removed title", 404, `{}`, 200, 1},
		{"changed IMDb code", 200, `{"id":9,"imdb_id":"tt0000009","title":"Wrong"}`, 200, 1},
		{"bad response ID", 200, `{"id":99}`, 200, 1},
		{"temporary failure", 503, `{}`, 500, 0},
		{"rate limited", 429, `{}`, 500, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
				"/movie/9":        func(*http.Request) (int, string) { return tc.status, tc.body },
				"/find/tt0113277": findReply(`{"id":10}`, ""),
				"/movie/10":       reply(movieDetailsBody),
			})
			if err := store.saveTmdbTitle(t.Context(), tmdbTitle{Kind: movie, ImdbCode: "tt0113277", TmdbID: 9}); err != nil {
				t.Fatal(err)
			}
			rec := request(t, handler, "GET", "/secret/c=au/meta/movie/tt0113277.json", "", "", tc.wantStatus)
			if fake.count("/movie/9") != 1 || fake.count("/find/tt0113277") != tc.wantFind || fake.count("/movie/10") != tc.wantFind {
				t.Errorf("calls = %v", fake.calls)
			}
			if tc.wantStatus != 200 {
				return
			}
			if decode[struct{ Meta metaDetail }](t, rec).Meta.Name != "Heat" {
				t.Error("did not return the replacement title")
			}
			request(t, handler, "GET", "/secret/c=au/meta/movie/tt0113277.json", "", "", 200)
			if fake.count("/movie/9") != 1 || fake.count("/find/tt0113277") != 1 || fake.count("/movie/10") != 2 {
				t.Errorf("replacement mapping not reused: %v", fake.calls)
			}
			row, found, err := store.findTmdbTitle(t.Context(), movie, 10)
			if err != nil || !found || row.ImdbCode != "tt0113277" || row.CheckedAt != 0 || row.HasReleaseData {
				t.Errorf("replacement should still need a catalog lookup: %+v, %v", row, err)
			}
		})
	}
}

func TestMetaStoredSeriesID(t *testing.T) {
	for _, tc := range []struct {
		name, externalIDs, findResult string
		status, finds                 int
	}{
		{"missing code", `null`, "", 200, 0},
		{"malformed IDs", `42`, "", 200, 0},
		{"malformed code", `{"imdb_id":42}`, "", 200, 0},
		{"no new match", `{"imdb_id":"tt0000009"}`, "", 404, 1},
		{"same rejected ID", `{"imdb_id":"tt0000009"}`, `{"id":20}`, 404, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler, fake, store := catalogServer(t, map[string]func(*http.Request) (int, string){
				"/tv/20":          reply(`{"id":20,"name":"Show","external_ids":` + tc.externalIDs + `}`),
				"/find/tt0903747": findReply("", tc.findResult),
			})
			if err := store.saveTmdbTitle(t.Context(), tmdbTitle{Kind: series, ImdbCode: "tt0903747", TmdbID: 20}); err != nil {
				t.Fatal(err)
			}
			request(t, handler, "GET", "/secret/c=au/meta/series/tt0903747.json", "", "", tc.status)
			if fake.count("/tv/20") != 1 || fake.count("/find/tt0903747") != tc.finds {
				t.Errorf("calls = %v", fake.calls)
			}
		})
	}
}

func TestMetaRoutes(t *testing.T) {
	handler, fake, _ := catalogServer(t, map[string]func(*http.Request) (int, string){
		"/find/tt0000001": findReply(`{"id":1}`, ""),
		"/find/tt0000002": func(*http.Request) (int, string) { return 503, "{}" },
		"/find/tt0000003": findReply(`{"id":3}`, ""),
		"/movie/3":        func(*http.Request) (int, string) { return 500, "{}" },
	})
	// A movie ID asked for as a series has no TMDB match, so the client tries the next addon.
	request(t, handler, "GET", "/secret/c=au/meta/series/tt0000001.json", "", "", 404)
	request(t, handler, "GET", "/secret/c=au/meta/movie/tt0000002.json", "", "", 500)
	request(t, handler, "GET", "/secret/c=au/meta/movie/tt0000003.json", "", "", 500)
	for _, path := range []string{
		"/secret/meta/movie/tt0000001.json",
		"/secret/catalog=us/meta/movie/tt0000001.json",
		"/secret/c=au/meta/anime/tt0000001.json",
		"/secret/c=au/meta/movie/tt0000001",
		"/secret/c=au/meta/movie/tmdb:1.json",
		"/secret/c=au/meta/movie/tt0000001:1:2.json",
		"/wrong/c=au/meta/movie/tmdb:1.json",
	} {
		request(t, handler, "GET", path, "", "", 404)
	}
	request(t, handler, "GET", "/wrong/c=au/meta/movie/tt0000001.json", "", "", 403)
	if fake.count("/find/tt0000001") != 1 {
		t.Errorf("find calls = %d", fake.count("/find/tt0000001"))
	}
}

func TestReleaseInfo(t *testing.T) {
	for _, test := range []struct {
		kind, first, last, status, want string
	}{
		{movie, "1995-12-15", "", "Released", "1995"},
		{movie, "", "", "Planned", ""},
		{series, "2008-01-20", "2013-09-29", "Ended", "2008–2013"},
		{series, "2021-03-01", "2021-05-01", "Canceled", "2021"},
		{series, "2021-03-01", "", "Ended", "2021"},
		{series, "2021-03-01", "2024-05-01", "Returning Series", "2021–"},
		{series, "2026-03-01", "", "In Production", "2026–"},
		{series, "", "", "Planned", ""},
	} {
		if got := releaseInfo(test.kind, dateYear(test.first), dateYear(test.last), test.status); got != test.want {
			t.Errorf("releaseInfo(%s %q %q %s) = %q, want %q", test.kind, test.first, test.last, test.status, got, test.want)
		}
	}
}

func TestDateYear(t *testing.T) {
	for date, want := range map[string]sql.NullInt64{
		"1999-10-20": {Int64: 1999, Valid: true},
		"":           {},
		"1999":       {},
		"1999-13-01": {},
		"soon":       {},
	} {
		if got := dateYear(date); got != want {
			t.Errorf("dateYear(%q) = %+v, want %+v", date, got, want)
		}
	}
}
