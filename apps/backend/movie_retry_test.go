package main

import "testing"

func TestPortalRetryMovieFiles(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	_, err := store.db.Exec(`INSERT INTO torrent_file (hash,path,size,imdb_id,lookup_state) VALUES
		(?, '1. One (2001).mkv', 200000000, NULL, 0), (?, '2. Two (2002).mkv', 200000000, NULL, 0),
		(?, '3. Three (2003).mkv', 200000000, NULL, 0), (?, 'Four.2004.mkv', 200000000, 4321, 0),
		(?, 'Five.2005.mkv', 200000000, NULL, 1), (?, 'Extras/Clip.2006.mkv', 200000000, NULL, 0)`,
		testHash, testHash, testHash, testHash, testHash, testHash)
	if err != nil {
		t.Fatal(err)
	}
	matcher := &movieMatcher{signal: make(chan struct{}, 1)}
	h := (&server{store: store, torbox: &torBox{matcher: matcher}, keys: configSet("secret", false)}).routes()
	const url = "/api/torrents/" + testHash + "/files"
	const auth = "Bearer secret"
	const retry = `{"ids":[1,2],"retryMatching":true}`
	request(t, h, "PUT", url, "", retry, 401)
	for _, body := range []string{`{"ids":[1,1],"retryMatching":true}`, `{"ids":[1],"retryMatching":false}`, `{"ids":[1],"retryMatching":true,"imdbCode":null}`} {
		request(t, h, "PUT", url, auth, body, 400)
	}
	request(t, h, "PUT", url, auth, `{"ids":[1,99],"retryMatching":true}`, 404)
	for _, body := range []string{`{"ids":[1,4],"retryMatching":true}`, `{"ids":[1,5],"retryMatching":true}`, `{"ids":[1,6],"retryMatching":true}`} {
		request(t, h, "PUT", url, auth, body, 409)
	}
	if len(matcher.signal) != 0 {
		t.Fatal("rejected retry woke worker")
	}
	type response struct {
		Files []struct {
			CanRetry bool `json:"canRetry"`
			Pending  bool `json:"lookupPending"`
		} `json:"files"`
	}
	before := decode[response](t, request(t, h, "GET", url, auth, "", 200))
	if len(before.Files) != 6 {
		t.Fatal(before)
	}
	for i, f := range before.Files {
		if f.CanRetry != (i < 3) {
			t.Fatalf("unexpected eligibility: %+v", before)
		}
	}
	after := decode[response](t, request(t, h, "PUT", url, auth, retry, 200))
	if len(matcher.signal) != 1 || len(after.Files) != 6 || !after.Files[0].Pending || !after.Files[1].Pending || after.Files[0].CanRetry || !after.Files[2].CanRetry {
		t.Fatal(after)
	}
	request(t, h, "PUT", url, auth, retry, 409)
	request(t, h, "PUT", url, auth, `{"ids":[1],"imdbCode":"tt0005678"}`, 200)
	if err := store.finishLookup(ctx, []int64{1, 2}, 8888); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, testHash)
	if err != nil || files[0].ImdbID != 5678 || files[1].ImdbID != 8888 || files[2].pending() || files[3].ImdbID != 4321 || !files[4].pending() || files[5].pending() {
		t.Fatal(files, err)
	}
	if _, err := store.archiveTorrent(ctx, testHash); err != nil {
		t.Fatal(err)
	}
	request(t, h, "PUT", url, auth, `{"ids":[3],"retryMatching":true}`, 409)
}
