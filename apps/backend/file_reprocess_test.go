package main

import "testing"

func TestAdminReprocessFilesUsesSeriesInventoryRules(t *testing.T) {
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at) VALUES (?,1234,'Show',1000000000,1,1);
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES
			(?,'Show.S02E03.mkv',200000000,2), (?,'Show.S02E04-E05.mkv',200000000,2),
			(?,'06. Unknown season.mkv',200000000,2), (?,'Season 2/07. Numbered.mkv',200000000,2),
			(?,'Show.S02E08.mkv',200000000,0), (?,'Show.S02E09.mkv',200000000,1);
		INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode) VALUES (?,'Show.S02E10.mkv',200000000,2222,3,7);
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES (?,'Series 2/Episode 01 - All Present If Not Correct.avi',200000000,2);
	`, testHash, testHash, testHash, testHash, testHash, testHash, testHash, testHash, testHash); err != nil {
		t.Fatal(err)
	}
	h := (&server{store: store, keys: configSet("secret", false)}).routes()
	url := "/api/torrents/" + testHash + "/files/reprocess"
	const auth = "Bearer secret"
	request(t, h, "POST", url, "", "", 401)
	request(t, h, "POST", url, auth, "", 409)
	for _, kind := range []string{series, movie} {
		if err := store.saveTmdbTitle(t.Context(), tmdbTitle{Kind: kind, TmdbID: 1, ImdbCode: "tt0001234"}); err != nil {
			t.Fatal(err)
		}
	}
	request(t, h, "POST", url, auth, "", 409)
	if _, err := store.db.Exec(`DELETE FROM tmdb_title WHERE kind='movie'`); err != nil {
		t.Fatal(err)
	}
	type response struct {
		Files  []fileDTO
		Report fileReprocessReport
	}
	got := decode[response](t, request(t, h, "POST", url, auth, "", 200))
	if got.Report != (fileReprocessReport{Assigned: 3, NeedsReview: 2}) || len(got.Files) != 8 {
		t.Fatalf("result: %+v", got)
	}
	check := func(index, season, episode int, code string) {
		t.Helper()
		f := got.Files[index]
		if f.ImdbCode == nil || *f.ImdbCode != code || f.Season == nil || *f.Season != season || f.Episode == nil || *f.Episode != episode || f.Fallback {
			t.Fatalf("wrong assignment: %+v", f)
		}
	}
	check(0, 2, 3, "tt0001234")
	check(3, 2, 7, "tt0001234")
	check(6, 3, 7, "tt0002222")
	check(7, 2, 1, "tt0001234")
	if !got.Files[1].Fallback || !got.Files[2].Fallback || got.Files[4].ImdbCode != nil || got.Files[4].Fallback || !got.Files[5].Pending {
		t.Fatalf("changed ineligible files: %+v", got.Files)
	}
	got = decode[response](t, request(t, h, "POST", url, auth, "", 200))
	if got.Report != (fileReprocessReport{NeedsReview: 2}) {
		t.Fatal(got.Report)
	}
}

func TestReprocessMoviePackQueuesOnlyReviewFiles(t *testing.T) {
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at) VALUES (?,1234,'Pack',1000000000,1,1);
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES
			(?,'9. Pom Poko (1994).mkv',200000000,2), (?,'01.mkv',200000000,2),
			(?,'Cleared (1995).mkv',200000000,0);
	`, testHash, testHash, testHash, testHash); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if err := store.saveTmdbTitle(ctx, tmdbTitle{Kind: movie, TmdbID: 1, ImdbCode: "tt0001234"}); err != nil {
		t.Fatal(err)
	}
	got, err := store.reprocessFiles(ctx, testHash)
	if err != nil || got != (fileReprocessReport{Queued: 1, NeedsReview: 1}) {
		t.Fatal(got, err)
	}
	files, err := readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 3 || !files[0].pending() || files[1].Lookup != lookupReview || files[2].Lookup != lookupNone {
		t.Fatal(files, err)
	}
}
