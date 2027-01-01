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
	"time"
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
	box.store = seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	if _, err := box.store.inventory(t.Context(), testHash, media{Kind: movie, ImdbID: 1234}, []cachedFile{{1, "Example.mkv", minFileSize}}); err != nil {
		t.Fatal(err)
	}
	_, err = box.download(t.Context(), testHash, 0, media{Kind: movie})
	if !errors.Is(err, errDownloading) || creates.Load() != 1 {
		t.Fatalf("download = %v, create count = %d", err, creates.Load())
	}
}

func seedStreamStore(t *testing.T, items []candidate) *storage {
	t.Helper()
	store := testStore(t, ":memory:")
	var torrents []torrent
	for _, item := range items {
		torrents = append(torrents, item.torrent)
	}
	if err := store.index(t.Context(), "1234", 1234, torrents, time.Now()); err != nil {
		t.Fatal(err)
	}
	return store
}

func TestTorBoxChecksBestCandidatesAndKeepsAllHits(t *testing.T) {
	var batches [][]string
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/mylist":
			// The account has 4K SDR, 1440p, 900p, and 720p streams.
			return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":"%040x"},{"hash":"%040x"},{"hash":"%040x"},{"hash":"%040x"}]}`, 33, 57, 56, 60)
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
		meta := metadata{Resolution: 720}
		if i <= 25 {
			meta.Resolution, meta.Color = 2160, 1
		} else if i <= 33 {
			meta.Resolution = 2160
		} else if i == 57 {
			meta.Resolution = 1440
		} else if i == 58 {
			meta.Resolution = 1200
		} else if i == 55 {
			meta.Resolution, meta.Color = 900, 1
		} else if i == 56 {
			meta.Resolution = 900
		} else if i == 59 {
			meta.Resolution = 1080
		}
		candidates = append(candidates, candidate{torrent: torrent{fmt.Sprintf("%040x", i), "Example", 700000000, 1}, metadata: meta})
	}
	slices.Reverse(candidates)
	box.store = seedStreamStore(t, candidates)
	streams, _, err := box.streams(t.Context(), "https://addon.example/secret", media{ImdbID: 1234, Kind: movie}, 2160, candidates)
	if err != nil || len(batches) != 1 || len(batches[0]) != 40 || len(streams) != 40 {
		t.Fatalf("got %d streams in %v, err = %v", len(streams), batches, err)
	}
	// Tiers win over account status. Within a tier, account status wins
	// over HDR, and HDR wins even at a lower resolution.
	for index, want := range map[int]string{
		0:  "[⭐] 4K",
		1:  "[⚡] 4K HDR",
		26: "[⚡] 4K",
		33: "[⭐] 1440p",
		34: "[⚡] 1200p",
		35: "[⭐] 900p",
		36: "[⚡] 900p HDR",
		37: "[⚡] 1080p",
		38: "[⭐] 720p",
		39: "[⚡] 720p",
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
	box.store = seedStreamStore(t, items)
	streams, _, err := box.streams(t.Context(), "", media{ImdbID: 1234, Kind: movie}, 2160, items)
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
	box.store = seedStreamStore(t, items)
	streams, _, err := box.streams(t.Context(), "", media{ImdbID: 1234, Kind: movie}, 1080, items)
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
		return candidate{torrent: torrent{hash(id), name, 1 << 30, seeds}, metadata: parseTorrentName(name).metadata}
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
	box.store = seedStreamStore(t, items)
	streams, _, err := box.streams(t.Context(), "", media{ImdbID: 1234, Kind: movie}, 2160, items)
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
		items = append(items, candidate{torrent: torrent{hash(i + 1), name, 1 << 30, 5}, metadata: parseTorrentName(name).metadata})
	}
	// More seeders must not outweigh pack coverage or a release group.
	items[0].Seeds = 100
	items[1].Seeds = 50
	box.store = seedStreamStore(t, items)
	streams, _, err := box.streams(t.Context(), "", media{ImdbID: 1234, Kind: series, Season: 1, Episode: 2}, 2160, items)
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
	box.store = seedStreamStore(t, items)
	streams, _, err := box.streams(t.Context(), "", media{ImdbID: 1234, Kind: movie}, 2160, items)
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
	if !rows[0].LastCheckedAt.Valid || rows[0].LastCachedAt != rows[0].LastCheckedAt {
		t.Errorf("hit = %+v", rows[0])
	}
	if !rows[1].LastCheckedAt.Valid || rows[1].LastCachedAt.Valid {
		t.Errorf("miss = %+v", rows[1])
	}
	if rows[2].LastCheckedAt.Valid || rows[2].LastCachedAt.Valid {
		t.Errorf("unchecked = %+v", rows[2])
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
			streams, _, err := box.streams(ctx, "", media{Kind: movie, ImdbID: 1234}, 2160, items)
			if err != nil || len(probes) != cacheBatchSize || slices.Contains(probes, last) || len(streams) != 0 {
				t.Fatalf("checked %d hashes, returned %d streams, err=%v", len(probes), len(streams), err)
			}
		})
	}
}
