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
	if err != nil || len(files) != 2 || !files[0].matches(other) || !files[1].pending() {
		t.Fatal(files, err)
	}
	secondID := files[1].ID
	if err := store.finishLookup(ctx, []int64{secondID}, 0); err != nil {
		t.Fatal(err)
	}
	// Only unassigned files can be retried when the inventory grows.
	if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{secondID}}); err != nil {
		t.Fatal(err)
	}
	one.ID = 9
	for _, view := range [][]cachedFile{{two}, {two, one, {3, "sub.srt", 100}}} {
		files, err = store.inventory(ctx, testHash, other, view)
		if err != nil || len(files) != 2 || files[1].pending() {
			t.Fatal("unchanged videos retried a cleared assignment", files, err)
		}
	}
	// A failed insert must also roll back retries for previously saved files.
	if _, err := store.inventory(ctx, testHash, parent, []cachedFile{three, three}); err == nil {
		t.Fatal("duplicate insert succeeded")
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 2 || files[1].pending() {
		t.Fatal(files, err)
	}
	if _, err := store.inventory(ctx, testHash, parent, []cachedFile{three}); err != nil {
		t.Fatal(err)
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || len(files) != 3 || files[0].ID != firstID || !files[0].matches(other) || files[0].pending() ||
		files[1].ID != secondID || !files[1].pending() || !files[2].pending() {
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
		if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=?1, last_cached_at=?1`, time.Now().Add(-age).UnixMilli()); err != nil {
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

func TestProbeBatchKeepsRankForPartialInventories(t *testing.T) {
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
	if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=1, last_cached_at=1, archived=(hash=?), imdb_id=CASE WHEN hash=? THEN 5678 ELSE imdb_id END`, items[0].Hash, items[1].Hash); err != nil {
		t.Fatal(err)
	}
	batch, rest, err := store.nextProbeBatch(ctx, media{Kind: series, ImdbID: 1234, Season: 1, Episode: 2}, items)
	if err != nil || len(batch) != cacheBatchSize || batch[0].Hash != items[2].Hash || batch[len(batch)-1].Hash != items[len(items)-2].Hash || len(rest) != 1 || rest[0].Hash != wanted {
		t.Fatalf("unexpected probe order: %v, remaining %v, err=%v", batch, rest, err)
	}
}

func TestMissAndMissingAssignmentShareCooldown(t *testing.T) {
	ctx := t.Context()
	now := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)
	target := media{Kind: movie, ImdbID: 1234}
	miss, partial, secondary := strings.Repeat("a", 40), strings.Repeat("b", 40), strings.Repeat("c", 40)
	hashes := []string{miss, partial, secondary}
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: miss}}, {torrent: torrent{Hash: partial}}, {torrent: torrent{Hash: secondary}}})
	// The second torrent was cached, but its only file belongs to another movie.
	// The third torrent has an exact file assignment under a different parent.
	if _, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size,imdb_id) VALUES
		(?, 'Other.mkv', ?, 5678), (?, 'Movie.mkv', ?, 1234)`, partial, minFileSize, secondary, minFileSize); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`UPDATE indexed_torrent SET imdb_id=5678 WHERE hash=?`, secondary); err != nil {
		t.Fatal(err)
	}
	stamp := now.Add(-30 * 24 * time.Hour).UnixMilli()
	if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=?1,
		last_cached_at=CASE hash WHEN ?2 THEN ?1 WHEN ?3 THEN ?1-1 END`, stamp, partial, secondary); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		at   time.Time
		want bool
	}{{now.Add(-time.Millisecond), true}, {now, false}} {
		got, err := store.skippedProbes(ctx, target, hashes, tc.at)
		if err != nil {
			t.Fatal(err)
		}
		for _, hash := range hashes {
			if got[hash] != tc.want {
				t.Errorf("%s at %v: got %v, want %v", hash, tc.at, got[hash], tc.want)
			}
		}
	}
}

func TestTorBoxMissRestartsCooldown(t *testing.T) {
	ctx := t.Context()
	items := []candidate{{torrent: torrent{testHash, "Movie", 1 << 30, 1}}}
	store := seedStreamStore(t, items)
	checks := 0
	box := torBox{store: store, token: "box", upstream: testUpstream(func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "mylist") {
			return 200, `{"success":true,"data":[]}`
		}
		checks++
		if checks <= 2 {
			return 200, `{"success":true,"data":[]}`
		}
		return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Movie.mkv","size":1073741824}]}]}`, testHash)
	})}
	check := func(wantChecks, wantStreams int) {
		t.Helper()
		streams, _, err := box.streams(ctx, "", media{Kind: movie, ImdbID: 1234}, 2160, items)
		if err != nil || checks != wantChecks || len(streams) != wantStreams {
			t.Fatalf("checks=%d streams=%v err=%v", checks, streams, err)
		}
	}
	expire := func() {
		t.Helper()
		if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=1`); err != nil {
			t.Fatal(err)
		}
	}
	check(1, 0)
	check(1, 0)
	expire()
	check(2, 0)
	check(2, 0)
	expire()
	check(3, 1)
	check(4, 1)
}

func TestProbeBatchKeepsRankForMisses(t *testing.T) {
	ctx := t.Context()
	target := media{Kind: movie, ImdbID: 1234}
	items := make([]candidate, cacheBatchSize+2)
	for i := range items {
		items[i].Hash = fmt.Sprintf("%040x", i+1)
	}
	store := seedStreamStore(t, items)
	// The best candidate previously missed. The last candidate has a partial inventory.
	miss, partial := items[0].Hash, items[len(items)-1].Hash
	if _, err := store.db.Exec(`UPDATE indexed_torrent SET last_checked_at=1, last_cached_at=CASE WHEN hash=?1 THEN 1 END WHERE hash IN (?1,?2)`, partial, miss); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size) VALUES (?, 'Other.mkv', ?)`, partial, minFileSize); err != nil {
		t.Fatal(err)
	}
	batch, rest, err := store.nextProbeBatch(ctx, target, items)
	if err != nil || len(batch) != cacheBatchSize || batch[0].Hash != miss || len(rest) != 2 || rest[0].Hash != items[cacheBatchSize].Hash || rest[1].Hash != partial {
		t.Fatalf("unexpected probe order: %v, remaining %v, err=%v", batch, rest, err)
	}
}

func TestPortalResetsCooldownWithoutCheckingTorBox(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{testHash, "Show.S01", 1 << 30, 1}}})
	app := &server{store: store, keys: configSet("secret", false)}
	handler := app.routes()
	const path = "/api/torrents/" + testHash + "/reset-cooldown"
	const auth = "Bearer secret"
	request(t, handler, "POST", path, "", "", 401)
	request(t, handler, "POST", "/api/torrents/invalid/reset-cooldown", auth, "", 400)
	request(t, handler, "POST", "/api/torrents/"+strings.Repeat("a", 40)+"/reset-cooldown", auth, "", 404)
	target := media{Kind: series, ImdbID: 1234, Season: 1, Episode: 1}
	hashes := []string{testHash}
	assertSkipped := func(want bool) {
		t.Helper()
		got, err := store.skippedProbes(ctx, target, hashes, time.Now())
		if err != nil || got[testHash] != want {
			t.Fatalf("got %v, want %v: %v", got, want, err)
		}
	}
	if err := store.markChecked(ctx, hashes, nil, nil); err != nil {
		t.Fatal(err)
	}
	assertSkipped(true)
	request(t, handler, "POST", path, auth, "", 200)
	assertSkipped(false)
	files, err := store.inventory(ctx, testHash, target, []cachedFile{{1, "Show.S01E01.mkv", minFileSize}})
	if err != nil || len(files) != 1 {
		t.Fatal(files, err)
	}
	if err := store.markChecked(ctx, hashes, hashes, nil); err != nil {
		t.Fatal(err)
	}
	before, err := store.findTorrent(ctx, testHash)
	if err != nil {
		t.Fatal(err)
	}
	target.Episode = 2
	assertSkipped(true)
	request(t, handler, "POST", path, auth, "", 200)
	assertSkipped(false)
	after, err := store.findTorrent(ctx, testHash)
	if err != nil || after.LastCheckedAt.Valid || after.LastCachedAt != before.LastCachedAt || after.UpdatedAt != before.UpdatedAt {
		t.Fatal(after, err)
	}
	target.Episode = 1
	saved, err := readFiles(ctx, store.db, testHash)
	if err != nil || len(saved) != 1 || saved[0].ID != files[0].ID || !saved[0].matches(target) {
		t.Fatal(saved, err)
	}
	if _, err := store.archiveTorrent(ctx, testHash); err != nil {
		t.Fatal(err)
	}
	request(t, handler, "POST", path, auth, "", 200)
	assertSkipped(true)
}

func TestPortalCacheClearsCooldownOnlyOnSuccess(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	const api = "/api/torrents/"
	const auth = "Bearer secret"
	for _, tc := range []struct {
		name           string
		finished, fail bool
	}{{"downloading", false, false}, {"downloaded", true, false}, {"failed", false, true}} {
		t.Run(tc.name, func(t *testing.T) {
			if err := store.markChecked(ctx, []string{testHash}, nil, nil); err != nil {
				t.Fatal(err)
			}
			box := &torBox{store: store, token: "box", upstream: testUpstream(func(r *http.Request) (int, string) {
				if !strings.HasSuffix(r.URL.Path, "/mylist") {
					t.Errorf("unexpected TorBox request: %s", r.URL.Path)
					return 500, "{}"
				}
				if tc.fail {
					return 500, `{}`
				}
				item := fmt.Sprintf(`{"hash":%q,"id":13,"download_finished":%t,"download_present":%t}`, testHash, tc.finished, tc.finished)
				if r.URL.Query().Get("id") == "" {
					item = "[" + item + "]"
				}
				return 200, `{"success":true,"data":` + item + `}`
			})}
			app := &server{store: store, keys: configSet("secret", false), torbox: box}
			status := 200
			if tc.fail {
				status = 500
			}
			request(t, app.routes(), "POST", api+testHash+"/cache", auth, "", status)
			row, err := store.findTorrent(ctx, testHash)
			if err != nil || row.LastCheckedAt.Valid != tc.fail || row.LastCachedAt.Valid {
				t.Fatal(row, err)
			}
		})
	}
}
