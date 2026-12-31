package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestPartialMoviePackGrowth(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	parent := media{Kind: movie, ImdbID: 1234}
	other := media{Kind: movie, ImdbID: 5678}
	one := cachedFile{1, "One.2001.mkv", minFileSize}
	two := cachedFile{2, "Two.2002.mkv", minFileSize}
	three := cachedFile{3, "Three.2003.mkv", minFileSize}
	files, err := store.inventory(ctx, testHash, parent, []cachedFile{one})
	if err != nil || len(files) != 1 || !files[0].matches(parent) {
		t.Fatal(files, err)
	}
	firstID := files[0].ID
	if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{firstID}, imdbID: other.ImdbID}); err != nil {
		t.Fatal(err)
	}
	// A check through the corrected title sees only the second movie.
	files, err = store.inventory(ctx, testHash, other, []cachedFile{two})
	if err != nil || len(files) != 2 || !files[0].matches(other) || !files[1].Pending {
		t.Fatal(files, err)
	}
	secondID := files[1].ID
	if err := store.finishLookup(ctx, []int64{secondID}, 0); err != nil {
		t.Fatal(err)
	}
	one.ID = 9
	for _, view := range [][]cachedFile{{two}, {two, one, {3, "sub.srt", 100}}} {
		files, err = store.inventory(ctx, testHash, other, view)
		if err != nil || len(files) != 2 || files[1].Pending {
			t.Fatal("unchanged videos retried a failed lookup", files, err)
		}
	}
	// A failed insert must also roll back retries for previously saved files.
	if _, err := store.inventory(ctx, testHash, parent, []cachedFile{three, three}); err == nil {
		t.Fatal("duplicate insert succeeded")
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 2 || files[1].Pending {
		t.Fatal(files, err)
	}
	if _, err := store.inventory(ctx, testHash, parent, []cachedFile{three}); err != nil {
		t.Fatal(err)
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 3 || files[0].ID != firstID || !files[0].matches(other) || files[0].Pending ||
		files[1].ID != secondID || !files[1].Pending || !files[2].Pending {
		t.Fatal(files, err)
	}
}

func TestPartialSeasonRecheck(t *testing.T) {
	ctx := t.Context()
	items := []candidate{{torrent: torrent{testHash, "Show.S01", 1 << 30, 1}}}
	store := seedStreamStore(t, items)
	target := media{Kind: series, ImdbID: 1234, Season: 1, Episode: 1}
	if _, err := store.inventory(ctx, testHash, target, []cachedFile{{1, "Show.S01E01.mkv", minFileSize}}); err != nil {
		t.Fatal(err)
	}
	checks := 0
	box := torBox{store: store, token: "box", upstream: testUpstream(func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "mylist") {
			return 200, `{"success":true,"data":[]}`
		}
		checks++
		return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Show.S01E02.mkv","size":1073741824}]}]}`, testHash)
	})}
	check := func(episode, wantChecks, wantStreams int) {
		t.Helper()
		target.Episode = episode
		streams, pending, err := box.streams(ctx, "", target, 2160, items)
		if err != nil || checks != wantChecks || len(streams) != wantStreams || pending {
			t.Fatalf("episode %d: checks=%d streams=%v pending=%v err=%v", episode, checks, streams, pending, err)
		}
	}
	setAge := func(age time.Duration) {
		t.Helper()
		if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=?`, time.Now().Add(-age).UnixMilli()); err != nil {
			t.Fatal(err)
		}
	}
	setAge(29 * 24 * time.Hour)
	check(2, 0, 0)
	setAge(30 * 24 * time.Hour)
	check(2, 1, 1)
	check(3, 1, 0) // The successful check restarted the interval.
	check(1, 2, 0) // Still saved but absent from the current cache.
	check(2, 3, 1)
}

func TestPartialRechecksFollowNormalProbes(t *testing.T) {
	ctx := t.Context()
	items := make([]candidate, cacheBatchSize+3)
	for i := range items {
		items[i].Hash = fmt.Sprintf("%040x", i+1)
	}
	store := seedStreamStore(t, items)
	wanted := items[len(items)-1].Hash
	if _, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode)
		SELECT hash,'Show.S01E01.mkv',?,imdb_id,1,CASE WHEN hash=? THEN 2 ELSE 1 END FROM indexed_torrent`, minFileSize, wanted); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=1, archived=(hash=?), imdb_id=CASE WHEN hash=? THEN 5678 ELSE imdb_id END`, items[0].Hash, items[1].Hash); err != nil {
		t.Fatal(err)
	}
	batch, rest, err := store.nextProbeBatch(ctx, media{Kind: series, ImdbID: 1234, Season: 1, Episode: 2}, items)
	if err != nil || len(batch) != cacheBatchSize || batch[0].Hash != wanted || len(rest) != 1 || batch[1].Hash != items[2].Hash {
		t.Fatalf("unexpected probe order: %v, remaining %v, err=%v", batch, rest, err)
	}
}
