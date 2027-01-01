package main

import (
	"net/http"
	"path/filepath"
	"testing"
)

func TestReviewedMovieRetryOnce(t *testing.T) {
	ctx := t.Context()
	db := filepath.Join(t.TempDir(), "review.db")
	store := testStore(t, db)
	if _, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at,archived) VALUES
			('pack',1234,'Studio Ghibli',4000000000,1,1,0),
			('archive',2345,'Archive',4000000000,1,1,1),
			('show',3456,'Series',4000000000,1,1,0),
			('episodes',4567,'Episode pack',4000000000,1,1,0);
		INSERT INTO tmdb_title(kind,tmdb_id,imdb_code,has_release_data,checked_at) VALUES ('series',1,'tt0003456',0,1);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,lookup_state) VALUES
			(1,'pack','Film Studio Ghibli/(1986) Laputa - Castello Nel Cielo.mkv',200000000,NULL,2),
			(2,'pack','Unknown [1990].mkv',200000000,NULL,2),
			(3,'pack','01.mkv',200000000,NULL,2),
			(4,'pack','Movie S01E01-E03.mkv',200000000,NULL,2),
			(5,'pack','Sample/Laputa.mkv',200000000,NULL,2),
			(6,'pack','Disc 2/Feature.mkv',200000000,NULL,2),
			(7,'pack','Short Movie.mkv',1000000,NULL,2),
			(8,'pack','Cleared (1986).mkv',200000000,NULL,0),
			(9,'pack','Confirmed (1988).mkv',200000000,1234,0),
			(10,'archive','Archived (1986).mkv',200000000,NULL,2),
			(11,'show','Known series (1986).mkv',200000000,NULL,2),
			(12,'episodes','Episode pack (1986).mkv',200000000,NULL,2);
		INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode) VALUES ('episodes','S01E01.mkv',200000000,4567,1,1);
	`); err != nil {
		t.Fatal(err)
	}
	assertState := func(id int64, want lookupState, imdb int64) {
		t.Helper()
		var state lookupState
		var got int64
		err := store.db.QueryRow(`SELECT lookup_state,coalesce(imdb_id,0) FROM torrent_file WHERE id=?`, id).Scan(&state, &got)
		if err != nil || state != want || got != imdb {
			t.Fatalf("file %d state = %v, IMDb = %d, error = %v; want %v, %d", id, state, got, err, want, imdb)
		}
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	assertState(1, lookupPending, 0)
	assertState(2, lookupPending, 0)
	for _, id := range []int64{3, 4, 5, 6, 7, 10, 11, 12} {
		assertState(id, lookupReview, 0)
	}
	assertState(8, lookupNone, 0)
	assertState(9, lookupNone, 1234)

	var searches int
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		if r.URL.Path == "/3/movie/10515" {
			return 200, `{"id":10515,"title":"Castle in the Sky","imdb_id":"tt0092067","release_date":"1986-08-02"}`
		}
		searches++
		if r.URL.Path != "/3/search/movie" {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		query := r.URL.Query()
		switch query.Get("query") {
		case "laputa castello nel cielo":
			if query.Get("primary_release_year") != "1986" {
				t.Error("missing Laputa release year")
			}
			return 200, `{"results":[{"id":10515,"release_date":"1986-08-02"}]}`
		case "unknown":
			return 200, `{"results":[]}`
		default:
			t.Errorf("unexpected title %s", query.Get("query"))
			return 500, `{}`
		}
	}), store, "token")
	if err := (&movieMatcher{client: *client}).sweep(ctx); err != nil || searches != 2 {
		t.Fatal(searches, err)
	}
	assertState(1, lookupNone, 92067)
	assertState(2, lookupReview, 0)
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, db)
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	assertState(1, lookupNone, 92067)
	assertState(2, lookupReview, 0)
}

func TestReviewedMovieRetryRollback(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at) VALUES ('pack',1234,'Pack',1000000000,1,1);
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES
			('pack','First Movie.mkv',200000000,2), ('pack','Second Movie.mkv',200000000,2);
		CREATE TRIGGER reject_review_retry BEFORE UPDATE OF lookup_state ON torrent_file
		WHEN NEW.id=2 AND NEW.lookup_state=1 BEGIN SELECT RAISE(ABORT,'cannot requeue'); END;
	`); err != nil {
		t.Fatal(err)
	}
	if err := store.retryReviewedMovies(ctx); err == nil {
		t.Fatal("expected migration to fail")
	}
	var marker, queued int
	if err := store.db.QueryRow(`SELECT (SELECT count(*) FROM streammate_migration WHERE name=?),
		(SELECT count(*) FROM torrent_file WHERE lookup_state=1)`, retryReviewedMoviesMarker).Scan(&marker, &queued); err != nil || marker != 0 || queued != 0 {
		t.Fatal(marker, queued, err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER reject_review_retry`); err != nil {
		t.Fatal(err)
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.db.QueryRow(`SELECT count(*) FROM torrent_file WHERE lookup_state=1`).Scan(&queued); err != nil || queued != 2 {
		t.Fatal(queued, err)
	}
}

func TestReviewedMovieRetryAfterTrackPrefixFix(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`
		INSERT INTO streammate_migration(name) VALUES (?);
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at) VALUES ('pack',1234,'Studio Ghibli',1000000000,1,1);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,lookup_state) VALUES
			(1,'pack','9. Pom Poko (1994) (1080p BluRay x265).mkv',200000000,NULL,2),
			(2,'pack','10. Cleared (1995).mkv',200000000,NULL,0),
			(3,'pack','11. Confirmed (1996).mkv',200000000,1234,0);
	`, retryReviewedMoviesMarker); err != nil {
		t.Fatal(err)
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, "pack")
	if err != nil || len(files) != 3 || !files[0].pending() || files[0].ImdbID != 0 ||
		files[1].Lookup != lookupNone || files[1].ImdbID != 0 ||
		files[2].Lookup != lookupNone || files[2].ImdbID != 1234 {
		t.Fatalf("after requeue: %+v, %v", files, err)
	}

	var searches int
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/3/search/movie":
			searches++
			query := r.URL.Query()
			if query.Get("query") != "pom poko" || query.Get("primary_release_year") != "1994" {
				t.Errorf("unexpected search %v", query)
			}
			return 200, `{"results":[]}`
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			return 500, `{}`
		}
	}), store, "token")
	if err := (&movieMatcher{client: *client}).sweep(ctx); err != nil || searches != 1 {
		t.Fatalf("searches=%d, error=%v", searches, err)
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	files, err = readFiles(ctx, store.db, "pack")
	if err != nil || len(files) != 3 || files[0].Lookup != lookupReview {
		t.Fatalf("retry after migration: %+v, %v", files, err)
	}
}

func TestReviewedMovieRetryAfterBracketFix(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`
		INSERT INTO streammate_migration(name) VALUES (?), (?);
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at) VALUES ('pack',1234,'Studio Ghibli',1000000000,1,1);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,lookup_state) VALUES
			(1,'pack','[AnimeRG] The Wind Rises (2013) [MULTI-AUDIO] [1080p] [x265] [pseudo].mkv',200000000,NULL,2),
			(2,'pack','[AnimeRG] Cleared (1995).mkv',200000000,NULL,0),
			(3,'pack','[AnimeRG] Confirmed (1996).mkv',200000000,1234,0);
	`, retryReviewedMoviesMarker, retryAfterTrackPrefixFixMarker); err != nil {
		t.Fatal(err)
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, "pack")
	if err != nil || len(files) != 3 || !files[0].pending() || files[0].ImdbID != 0 ||
		files[1].Lookup != lookupNone || files[1].ImdbID != 0 ||
		files[2].Lookup != lookupNone || files[2].ImdbID != 1234 {
		t.Fatalf("after requeue: %+v, %v", files, err)
	}
	var searches int
	client := newTMDBClient(testUpstream(func(r *http.Request) (int, string) {
		searches++
		query := r.URL.Query()
		if r.URL.Path != "/3/search/movie" || query.Get("query") != "the wind rises" || query.Get("primary_release_year") != "2013" {
			t.Errorf("unexpected search %s %v", r.URL.Path, query)
		}
		return 200, `{"results":[]}`
	}), store, "token")
	matcher := &movieMatcher{client: *client}
	if err := matcher.sweep(ctx); err != nil || searches != 1 {
		t.Fatalf("searches=%d, error=%v", searches, err)
	}
	if err := store.retryReviewedMovies(ctx); err != nil {
		t.Fatal(err)
	}
	if err := matcher.sweep(ctx); err != nil || searches != 1 {
		t.Fatalf("migration requeued a second time: searches=%d, error=%v", searches, err)
	}
}
