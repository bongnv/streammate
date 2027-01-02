package main

import (
	"net/http"
	"testing"
)

func TestPackMovieYearSources(t *testing.T) {
	for name, want := range map[string]movieKey{
		"Dune (1984)/Dune.2021.1080p.mkv":          {"dune", 2021},
		"Movies/Dune_(1984)/Dune.1080p.BluRay.mkv": {"dune", 1984},

		"1984/Dune.mkv":             {"dune", 1984},
		"Dune (1984-2021)/Dune.mkv": {"dune", 0},
		"1917.mkv":                  {"1917", 0},
		"01.mkv":                    {},
		"Movie.mkv":                 {},
		"Video.1080p.mkv":           {},
	} {
		if got := movieFileKey(parseTorrentFilePath(name)); got != want {
			t.Errorf("%s got %+v want %+v", name, got, want)
		}
	}
}

func TestMoviePackOptionalYear(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	files, err := store.inventory(ctx, testHash, media{Kind: movie, ImdbID: 1234}, []cachedFile{
		{1, "Dune.1080p.mkv", minFileSize}, {2, "Alien (1979)/Alien.mkv", minFileSize}, {3, "01.mkv", minFileSize},
	})
	if err != nil || len(files) != 3 || !files[0].pending() || !files[1].pending() || files[2].ImdbID != 0 || files[2].Lookup != lookupReview {
		t.Fatal(files, err)
	}
	calls := 0
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		calls++
		q := r.URL.Query()
		switch {
		case r.URL.Path == "/3/movie/42":
			return 200, `{"id":42,"title":"Dune","imdb_id":"tt0005678","release_date":"2021-01-01"}`
		case q.Get("query") == "dune" && !q.Has("primary_release_year"):
			return 200, `{"results":[{"id":42,"release_date":"2021-01-01"},{"id":43}]}`
		case q.Get("query") == "alien" && q.Get("primary_release_year") == "1979":
			return 200, `{"results":[]}`
		default:
			t.Error("unexpected request", r.URL.Path, q.Get("query"))
			return 500, "{}"
		}
	}), store, "test")
	if err := (&movieMatcher{client: *client}).sweep(ctx); err != nil {
		t.Fatal(err)
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || calls != 3 || len(files) != 3 || files[0].ImdbID != 5678 || files[0].Lookup != lookupNone || files[1].ImdbID != 0 || files[1].Lookup != lookupReview || files[2].Lookup != lookupReview || files[2].ImdbID != 0 {
		t.Fatal(files, err, calls)
	}
}

func TestReviewUnassignedMovieFiles(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}, {torrent: torrent{Hash: "other"}}})
	files, err := store.inventory(ctx, testHash, media{Kind: movie, ImdbID: 1234}, []cachedFile{
		{1, "Video.mkv", minFileSize}, {2, "One.mkv", minFileSize}, {3, "Two.mkv", minFileSize},
	})
	if err != nil || len(files) != 3 {
		t.Fatal(files, err)
	}
	if err = store.finishLookup(ctx, []int64{files[1].ID}, 0); err != nil {
		t.Fatal(err)
	}
	if err = store.finishLookup(ctx, []int64{files[2].ID}, 1234); err != nil {
		t.Fatal(err)
	}
	h := (&server{store: store, keys: configSet("secret", false)}).routes()
	const auth = "Bearer secret"
	const list = "/api/torrents?needsReview=true"
	const url = "/api/torrents/" + testHash + "/files"
	request(t, h, "GET", list, "", "", 401)
	request(t, h, "GET", list+"&imdbCode=tt0001234", auth, "", 400)
	rows := decode[[]torrentDTO](t, request(t, h, "GET", list, auth, "", 200))
	if len(rows) != 1 || rows[0].Hash != testHash || rows[0].FallbackCount != 2 {
		t.Fatal(rows)
	}
	type response struct {
		Files   []fileDTO
		Torrent torrentDTO
	}
	before := decode[response](t, request(t, h, "GET", url, auth, "", 200))
	if len(before.Files) != 3 || !before.Files[0].Fallback || !before.Files[1].Fallback || before.Files[0].ImdbCode != nil || before.Files[1].ImdbCode != nil || before.Files[1].CanRetry || before.Files[2].Fallback {
		t.Fatal(before)
	}
	const confirm = `{"ids":[1],"confirmFallback":true}`
	request(t, h, "PUT", url, auth, confirm, 409)
	request(t, h, "PUT", url, auth, `{"ids":[2],"retryMatching":true}`, 409)
	request(t, h, "PUT", url, auth, `{"ids":[1,2],"applyParent":true}`, 400)
	request(t, h, "PUT", url, auth, `{"ids":[1],"applyParent":true}`, 400)
	request(t, h, "PUT", url, auth, `{"ids":[1,2],"imdbCode":"tt0001234"}`, 400)
	request(t, h, "PUT", url, auth, `{"ids":[1,2],"imdbCode":null}`, 400)
	after := decode[response](t, request(t, h, "PUT", url, auth, `{"ids":[1],"imdbCode":"tt0001234"}`, 200))
	if after.Files[0].Fallback || *after.Files[0].ImdbCode != "tt0001234" || after.Torrent.FallbackCount != 1 {
		t.Fatal(after)
	}
	request(t, h, "PUT", url, auth, confirm, 409)
	request(t, h, "PUT", url, auth, `{"ids":[2],"imdbCode":"tt0005678"}`, 200)
	if got := decode[[]torrentDTO](t, request(t, h, "GET", list, auth, "", 200)); len(got) != 0 {
		t.Fatal(got)
	}
}
