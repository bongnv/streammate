package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestTorBoxCleanupDoesNotBlockAccountReads(t *testing.T) {
	started := make(chan struct{})
	finished := make(chan struct{})
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			return 200, fmt.Sprintf(`{"success":true,"data":[{"id":12,"hash":%q,"download_finished":true}]}`, testHash)
		case "/v1/api/torrents/controltorrent":
			close(started)
			<-r.Context().Done()
			close(finished)
			return 200, `{"success":true,"data":null}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	box := &torBox{upstream: client, token: "token", lifecycle: ctx}
	done := make(chan error, 1)
	go func() {
		rows, err := box.myTorrents(ctx)
		if err == nil && len(rows) != 0 {
			err = fmt.Errorf("account included expired torrent: %v", rows)
		}
		done <- err
	}()
	await(t, started)
	if err := await(t, done); err != nil {
		t.Fatal(err)
	}
	cancel()
	await(t, finished)
}

func TestTorBoxMissingAccountDataCanBeRetried(t *testing.T) {
	var calls atomic.Int32
	client := testUpstream(func(_ *http.Request) (int, string) {
		if calls.Add(1) == 1 {
			return 200, `{"success":true,"data":null}`
		}
		return 200, `{"success":true,"data":[]}`
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	if _, err := box.myTorrents(t.Context()); err == nil {
		t.Fatal("missing account data was accepted")
	}
	if _, err := box.myTorrents(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := box.myTorrents(t.Context()); err != nil || calls.Load() != 2 {
		t.Fatalf("expected successful second response to be cached, calls = %d, err = %v", calls.Load(), err)
	}
}

func TestTorBoxAddsOnceAndDetectsDownloading(t *testing.T) {
	var creates atomic.Int32
	client := testUpstream(func(r *http.Request) (int, string) {
		item := fmt.Sprintf(`{"hash":%q,"id":13,"name":"Example","size":700000000,"download_state":"downloading"}`, testHash)
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			if r.URL.Query().Get("id") == "13" {
				return 200, `{"success":true,"data":` + item + `}`
			}
			if creates.Load() == 0 {
				return 200, `{"success":true,"data":[]}`
			}
			return 200, `{"success":true,"data":[` + item + `]}`
		case "/v1/api/torrents/createtorrent":
			creates.Add(1)
			if r.Method != http.MethodPost || r.ParseForm() != nil ||
				r.PostForm.Get("magnet") != "magnet:?xt=urn:btih:"+testHash ||
				r.PostForm.Get("allow_zip") != "false" || r.PostForm.Get("seed") != "3" {
				t.Errorf("TorBox create form = %v", r.PostForm)
			}
			return 200, `{"success":true,"data":{"torrent_id":13}}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	item, alreadyAdded, err := box.ensureTorrent(t.Context(), testHash)
	if err != nil || alreadyAdded || item.ID != 13 || item.State != "downloading" {
		t.Fatalf("cache output = %+v, already added = %v, err = %v", item, alreadyAdded, err)
	}
	_, err = box.download(t.Context(), testHash, 0, 0)
	if !errors.Is(err, errDownloading) || creates.Load() != 1 {
		t.Fatalf("download = %v, create count = %d", err, creates.Load())
	}
}

func TestTorBoxChecksBestCandidatesAndKeepsAllHits(t *testing.T) {
	var batches [][]string
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			// The account has a 4K SDR stream and a 1080p stream.
			return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":"%040x"},{"hash":"%040x"}]}`, 35, 60)
		case "/v1/api/torrents/checkcached":
			hashes := r.URL.Query()["hash"]
			batches = append(batches, hashes)
			var items []string
			for _, hash := range hashes {
				items = append(items, fmt.Sprintf(`{"hash":%q,"files":[{"id":1,"name":"Example.mkv","size":700000000}]}`, hash))
			}
			return 200, `{"success":true,"data":[` + strings.Join(items, ",") + `]}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	var candidates []candidate
	for i := 1; i <= 60; i++ {
		meta := metadata{Resolution: 1080}
		if i <= 25 {
			meta.Resolution, meta.Color = 2160, 1
		} else if i <= 35 {
			meta.Resolution = 2160
		}
		candidates = append(candidates, candidate{torrent: torrent{fmt.Sprintf("%040x", i), "Example", 700000000, 1}, metadata: meta})
	}
	slices.Reverse(candidates)
	streams, err := box.streams(t.Context(), "https://addon.example/secret", media{Kind: movie}, 2160, candidates)
	if err != nil || len(batches) != 1 || len(batches[0]) != 40 || len(streams) != 40 {
		t.Fatalf("got %d streams in %v, err = %v", len(streams), batches, err)
	}
	// Resolution wins over account status, which wins over HDR.
	for index, want := range map[int]string{
		0:  "[⭐] 4K",
		1:  "[⚡] 4K HDR",
		26: "[⚡] 4K",
		35: "[⭐] 1080p",
		36: "[⚡] 1080p",
	} {
		if got := streams[index].Name; got != want {
			t.Errorf("stream %d = %q, want %q", index, got, want)
		}
	}
}

func TestTorBoxStopsAtStreamTarget(t *testing.T) {
	var batches []int
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			return 200, `{"success":true,"data":[]}`
		case "/v1/api/torrents/checkcached":
			hashes := r.URL.Query()["hash"]
			batches = append(batches, len(hashes))
			// Only the first 12 hashes of the first batch are cached.
			var items []string
			for _, hash := range hashes[:min(12, len(hashes))] {
				if len(batches) == 1 {
					items = append(items, fmt.Sprintf(`{"hash":%q,"files":[{"id":1,"name":"Example.mkv","size":700000000}]}`, hash))
				}
			}
			return 200, `{"success":true,"data":[` + strings.Join(items, ",") + `]}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	items := make([]candidate, 100)
	for i := range items {
		items[i] = candidate{torrent: torrent{Hash: fmt.Sprintf("%040x", i+1)}, metadata: metadata{Resolution: 1080}}
	}
	streams, err := box.streams(t.Context(), "", media{Kind: movie}, 2160, items)
	if err != nil || len(streams) != 12 || !slices.Equal(batches, []int{40}) {
		t.Fatalf("batches = %v, %d streams, err = %v", batches, len(streams), err)
	}
}

func TestTorBoxCapsResolution(t *testing.T) {
	var checked []string
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			return 200, `{"success":true,"data":[]}`
		case "/v1/api/torrents/checkcached":
			checked = r.URL.Query()["hash"]
			files := map[string]string{
				fmt.Sprintf("%040x", 2): "Example.1080p.mkv",
				fmt.Sprintf("%040x", 3): "Example.2160p.mkv",
				fmt.Sprintf("%040x", 4): "Example.mkv",
			}
			var items []string
			for _, hash := range checked {
				items = append(items, fmt.Sprintf(`{"hash":%q,"files":[{"id":1,"name":%q,"size":700000000}]}`, hash, files[hash]))
			}
			return 200, `{"success":true,"data":[` + strings.Join(items, ",") + `]}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	items := []candidate{
		{torrent: torrent{Hash: fmt.Sprintf("%040x", 1)}, metadata: metadata{Resolution: 2160}},
		{torrent: torrent{Hash: fmt.Sprintf("%040x", 2)}, metadata: metadata{Resolution: 1080}},
		{torrent: torrent{Hash: fmt.Sprintf("%040x", 3)}},
		{torrent: torrent{Hash: fmt.Sprintf("%040x", 4)}},
	}
	streams, err := box.streams(t.Context(), "", media{Kind: movie}, 1080, items)
	if err != nil || len(checked) != 3 || slices.Contains(checked, fmt.Sprintf("%040x", 1)) {
		t.Fatalf("checked = %v, err = %v", checked, err)
	}
	if len(streams) != 2 || streams[0].Name != "[⚡] 1080p" || streams[1].Name != "[⚡]" {
		t.Errorf("streams = %+v", streams)
	}
}

func TestTorBoxPrefersReleaseGroupsAndDescribesStreams(t *testing.T) {
	hash := func(i int) string { return fmt.Sprintf("%040x", i) }
	files := map[string]string{
		hash(1): `{"id":1,"name":"Example.2020.1080p.BluRay.x264.mkv","size":900000000}`,
		hash(2): `{"id":1,"name":"Example.2020.1080p.BluRay.x264.TrueHD.Atmos-SPARKS.mkv","size":700000000}`,
		hash(3): `{"id":1,"name":"01.mkv","size":800000000}`,
		hash(4): `{"id":1,"name":"Example.2020.720p.WEB.x264.AAC-ReallyLongGroupName.mkv","size":600000000}`,
		hash(5): `{"id":1,"name":"Example.2020.480p.Atmos.mkv","size":600000000}`,
		hash(6): `{"id":1,"name":"Example.2020.480p.AC3.mkv","size":500000000}`,
	}
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			return 200, `{"success":true,"data":[]}`
		case "/v1/api/torrents/checkcached":
			var items []string
			for _, h := range r.URL.Query()["hash"] {
				items = append(items, fmt.Sprintf(`{"hash":%q,"files":[%s]}`, h, files[h]))
			}
			return 200, `{"success":true,"data":[` + strings.Join(items, ",") + `]}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	item := func(id int, name string, seeds int64) candidate {
		return candidate{torrent: torrent{hash(id), name, 1 << 30, seeds}, metadata: parseMetadata(name)}
	}
	items := []candidate{
		item(1, "Example 2020 1080p BluRay x264", 100),
		item(2, "Example 2020 1080p BluRay x264", 40),
		item(3, "Example.2020.1080p.BluRay.x264.DTS-NTb", 5),
		item(4, "Example 2020 720p WEB x264", 200),
		item(6, "Example 2020 480p TrueHD Atmos", 5),
		item(5, "Example 2020 480p TrueHD", 5),
	}
	// Probe NTb first so the final sort cannot rely on cache check order.
	items[2].LastCachedAt = 1
	streams, err := box.streams(t.Context(), "", media{Kind: movie}, 2160, items)
	if err != nil || len(streams) != 6 {
		t.Fatalf("streams = %+v, %v", streams, err)
	}
	var details []string
	for _, stream := range streams {
		_, line, _ := strings.Cut(stream.Title, "\n")
		details = append(details, line)
	}
	// Both named releases beat the more seeded unnamed one. SPARKS beats
	// the larger NTb by seeder count. At 480p the counts tie, so size wins.
	// NTb inherits group and audio from the torrent. AC3 overrides Atmos.
	want := []string{
		"Blu-ray | x264 | TrueHD Atmos | SPARKS",
		"Blu-ray | x264 | DTS | NTb",
		"Blu-ray | x264",
		"Web | x264 | AAC | ReallyLong...",
		"TrueHD Atmos",
		"DD",
	}
	if !slices.Equal(details, want) {
		t.Fatalf("details = %q, want %q", details, want)
	}
}

func TestTorBoxPrefersReleaseGroupsOverSeriesPacks(t *testing.T) {
	hash := func(i int) string { return fmt.Sprintf("%040x", i) }
	files := map[string]string{
		hash(1): `{"id":1,"name":"Show.S01E02.1080p.WEB.x264.mkv","size":900000000}`,
		hash(2): `{"id":1,"name":"Show.S01E02.1080p.WEB.x264.mkv","size":800000000}`,
		hash(3): `{"id":1,"name":"Show.S01E02.1080p.WEB.x264-SINGLE.mkv","size":700000000}`,
		hash(4): `{"id":1,"name":"Show.S01E02.1080p.WEB.x264-PACK.mkv","size":600000000}`,
		hash(5): `{"id":1,"name":"Show.S01E02.2160p.WEB.x264.mkv","size":500000000}`,
	}
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			return 200, `{"success":true,"data":[]}`
		case "/v1/api/torrents/checkcached":
			var items []string
			for _, h := range r.URL.Query()["hash"] {
				items = append(items, fmt.Sprintf(`{"hash":%q,"files":[%s]}`, h, files[h]))
			}
			return 200, `{"success":true,"data":[` + strings.Join(items, ",") + `]}`
		default:
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
			return 500, "{}"
		}
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context()}
	var items []candidate
	for i, name := range []string{
		"Show S01E02 1080p WEB x264",
		"Show S01 1080p WEB x264",
		"Show S01E02 1080p WEB x264-SINGLE",
		"Show S01 1080p WEB x264-PACK",
		"Show S01E02 2160p WEB x264",
	} {
		items = append(items, candidate{torrent: torrent{hash(i + 1), name, 1 << 30, 5}, metadata: parseMetadata(name)})
	}
	// More seeders must not outweigh pack coverage or a release group.
	items[0].Seeds = 100
	items[1].Seeds = 50
	streams, err := box.streams(t.Context(), "", media{Kind: series, Season: 1, Episode: 2}, 2160, items)
	if err != nil || len(streams) != 5 {
		t.Fatalf("streams = %+v, %v", streams, err)
	}
	var got []string
	for _, stream := range streams {
		got = append(got, strings.Split(stream.URL, "/")[2])
	}
	// Format comes first. At the same format, a release group beats a pack,
	// and packs beat single episodes among releases that share group status.
	want := []string{hash(5), hash(4), hash(3), hash(2), hash(1)}
	if !slices.Equal(got, want) {
		t.Fatalf("order = %q, want %q", got, want)
	}
}

func TestSelectFile(t *testing.T) {
	for _, test := range []struct {
		name            string
		season, episode int
		files           []cachedFile
		wantID          int64
	}{
		{"largest movie video", 0, 0, []cachedFile{{1, "extras.txt", 200}, {2, "movie.mp4", 100}, {3, "sample.mkv", 50}}, 2},
		{"largest exact episode", 1, 2, []cachedFile{{1, "Show.S01E02.mp4", 8}, {2, "Show.S01E02.mkv", 25}, {3, "Show.S01E20.mp4", 40}}, 2},
		{"parent season for bare tag", 2, 3, []cachedFile{{1, "Show/E03.mkv", 50}, {2, "Show S02/E03.mkv", 10}}, 2},
		{"alternate episode tags", 1, 2, []cachedFile{{1, "Show 1x02.mkv", 10}, {2, "Show Season 1 Episode 2.mp4", 20}}, 2},
		{"tagged pack cannot use fuzzy matches", 1, 2, []cachedFile{{1, "Show/E20.mkv", 10}, {2, "Show 102.mp4", 50}}, 0},
		{"compact fuzzy match beats larger loose match", 1, 2, []cachedFile{{1, "Show 0102.mkv", 10}, {2, "Show 02.mp4", 50}}, 1},
		{"loose fuzzy match", 1, 2, []cachedFile{{1, "Show 20.mkv", 50}, {2, "Show 02.mp4", 10}}, 2},
	} {
		t.Run(test.name, func(t *testing.T) {
			file := selectFile(test.files, test.season, test.episode)
			var got int64
			if file != nil {
				got = file.ID
			}
			if got != test.wantID {
				t.Fatalf("selected file = %+v, want ID %d", file, test.wantID)
			}
		})
	}
}

func TestTorBoxCapsCacheProbes(t *testing.T) {
	var batches []int
	client := testUpstream(func(r *http.Request) (int, string) {
		if r.URL.Path != "/v1/api/torrents/checkcached" {
			t.Errorf("unexpected TorBox call %s", r.URL.Path)
		}
		batches = append(batches, len(r.URL.Query()["hash"]))
		return 200, `{"success":true,"data":[]}`
	})
	box := &torBox{upstream: client, token: "token"}
	items := make([]candidate, 150)
	for i := range items {
		items[i] = candidate{torrent: torrent{Hash: fmt.Sprintf("%040x", i+1)}, metadata: metadata{Resolution: 1080}}
	}
	streams, err := box.streams(t.Context(), "", media{Kind: movie}, 2160, items)
	if err != nil || len(streams) != 0 || !slices.Equal(batches, []int{40, 40, 40}) {
		t.Fatalf("batches = %v, streams = %v, err = %v", batches, streams, err)
	}
}

func TestTorBoxRecordsCacheChecks(t *testing.T) {
	store := testStore(t, ":memory:")
	hit, miss, unchecked := strings.Repeat("a", 40), strings.Repeat("b", 40), strings.Repeat("c", 40)
	for _, hash := range []string{hit, miss, unchecked} {
		if _, err := store.createTorrent(t.Context(), indexedTorrent{torrent: torrent{hash, "Example", 700000000, 1}, ImdbID: 1234}); err != nil {
			t.Fatal(err)
		}
	}
	client := testUpstream(func(r *http.Request) (int, string) {
		return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Example.mkv","size":700000000}]},{"hash":%q,"files":[]}]}`, strings.ToUpper(hit), miss)
	})
	box := &torBox{upstream: client, token: "token", lifecycle: t.Context(), store: store}
	if _, err := box.cachedFiles(t.Context(), []string{hit, miss}); err != nil {
		t.Fatal(err)
	}
	rows := make([]indexedTorrent, 0, 3)
	for _, hash := range []string{hit, miss, unchecked} {
		row, err := store.findTorrent(t.Context(), hash)
		if err != nil {
			t.Fatal(err)
		}
		rows = append(rows, row)
	}
	got := enrichIndexed(rows)
	if got[0].LastCheckedAt == 0 || got[0].LastCachedAt != got[0].LastCheckedAt || got[0].knownMiss() {
		t.Errorf("hit = %+v", got[0])
	}
	if got[1].LastCheckedAt == 0 || got[1].LastCachedAt != 0 || !got[1].knownMiss() {
		t.Errorf("miss = %+v", got[1])
	}
	if got[2].LastCheckedAt != 0 || got[2].knownMiss() {
		t.Errorf("unchecked = %+v", got[2])
	}
}

func TestTorrentChangesDuringCacheCheck(t *testing.T) {
	for _, change := range []string{"archive", "reassign"} {
		t.Run(change, func(t *testing.T) {
			ctx := t.Context()
			store := testStore(t, ":memory:")
			items := make([]candidate, cacheBatchSize+1)
			for i := range items {
				items[i] = candidate{torrent: torrent{Hash: fmt.Sprintf("%040x", i+1), Seeds: 100 - int64(i)}}
			}
			first, last := items[0].Hash, items[len(items)-1].Hash
			for _, hash := range []string{first, last} {
				if _, err := store.createTorrent(ctx, indexedTorrent{torrent: torrent{Hash: hash}, ImdbID: 1234}); err != nil {
					t.Fatal(err)
				}
			}
			var probes []string
			client := testUpstream(func(r *http.Request) (int, string) {
				if strings.HasSuffix(r.URL.Path, "/mylist") {
					return 200, `{"success":true,"data":[]}`
				}
				probes = append(probes, r.URL.Query()["hash"]...)
				for _, hash := range []string{first, last} {
					var err error
					if change == "archive" {
						_, err = store.archiveTorrent(ctx, hash)
					} else {
						_, err = store.updateTorrent(ctx, indexedTorrent{torrent: torrent{Hash: hash}, ImdbID: 5678})
					}
					if err != nil {
						t.Error(err)
					}
				}
				return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Example.mkv","size":700000000}]}]}`, first)
			})
			box := &torBox{store: store, upstream: client, token: "token", lifecycle: ctx}
			streams, err := box.streams(ctx, "", media{Kind: movie, ImdbID: 1234}, 2160, items)
			if err != nil || len(probes) != cacheBatchSize || slices.Contains(probes, last) || len(streams) != 0 {
				t.Fatalf("checked %d hashes, returned %d streams, err=%v", len(probes), len(streams), err)
			}
		})
	}
}
