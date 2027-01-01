package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestPackPlayback(t *testing.T) {
	store := testStore(t, ":memory:")
	for _, id := range []int64{1234, 5678} {
		var rows []torrent
		if id == 1234 {
			rows = []torrent{{testHash, "Collection", 42 << 30, 3}}
		}
		if err := store.index(t.Context(), fmt.Sprint(id), id, rows, time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	client := testUpstream(func(r *http.Request) (int, string) {
		switch r.URL.Path {
		case "/v1/api/torrents/checkcached":
			return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"size":48318382080,"files":[{"id":1,"name":"Alpha.2001.mkv","size":16000000000},{"id":2,"name":"Beta.2002.1080p.mkv","size":15000000000}]}]}`, testHash)
		case "/v1/api/torrents/mylist":
			return 200, fmt.Sprintf(`{"success":true,"data":[{"id":34,"hash":%q,"download_state":"cached","download_finished":true,"download_present":true,"files":[{"id":52,"name":"Beta.2002.1080p.mkv","size":15000000000},{"id":51,"name":"Alpha.2001.mkv","size":16000000000}]}]}`, testHash)
		case "/v1/api/torrents/requestdl":
			if r.URL.Query().Get("file_id") != "52" {
				t.Errorf("wrong movie")
			}
			return 200, `{"success":true,"data":"https://media.example/beta"}`
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			return 500, "{}"
		}
	})
	ix := newIndexer(t.Context(), store, nil)
	defer ix.close()
	app := &server{store: store, index: ix, torbox: &torBox{store: store, upstream: client, token: "box"}, keys: configSet("secret", false)}
	h := app.routes()
	first := request(t, h, "GET", "/secret/stream/movie/tt0001234.json", "", "", 200)
	if first.Header().Get("Cache-Control") != "no-store" || len(decode[struct{ Streams []streamItem }](t, first).Streams) != 0 {
		t.Fatal("incomplete result served or cached")
	}
	row, err := store.findTorrent(t.Context(), testHash)
	if err != nil || row.Size != 45<<30 {
		t.Fatal(row, err)
	}
	files := "/api/torrents/" + testHash + "/files"
	edit := func(code string) {
		request(t, h, "PUT", files, "Bearer secret", `{"ids":[2],"imdbCode":`+code+`}`, 200)
	}
	edit(`"tt0005678"`)
	result := decode[struct {
		Streams     []streamItem
		ShouldCache bool
	}](t, request(t, h, "GET", "/secret/stream/movie/tt0005678.json", "", "", 200))
	if len(result.Streams) != 1 || result.ShouldCache || result.Streams[0].Hints.VideoSize != 15000000000 {
		t.Fatal(result)
	}
	url := result.Streams[0].URL
	redirect := request(t, h, "GET", url, "", "", 302)
	if redirect.Header().Get("Location") != "https://media.example/beta" || redirect.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(redirect.Header())
	}
	edit("null")
	for _, link := range []string{url, "/secret/download/" + testHash + "/0:0"} {
		if !strings.Contains(request(t, h, "GET", link, "", "", 302).Header().Get("Location"), "failed_unexpected") {
			t.Error("accepted stale link")
		}
	}
}

func TestLargeMoviePackQueuesEveryTitle(t *testing.T) {
	files := make([]torrentFile, 25)
	for i := range files {
		files[i] = torrentFile{Path: fmt.Sprintf("Film %d (2020).mkv", i+1), Size: minFileSize}
	}
	classifyFiles(files, media{Kind: movie, ImdbID: 1234}, movieKey{})
	for _, file := range files {
		if !file.pending() {
			t.Fatalf("%s was not queued", file.Path)
		}
	}
}

func TestLocalFileDecisions(t *testing.T) {
	for name, want := range map[string]movieKey{
		"Film Studio Ghibli/(1986) Laputa - Castello Nel Cielo.mkv":     {"laputa castello nel cielo", 1986},
		"Film Studio Ghibli/Laputa [1986] Castello Nel Cielo 1080p.mkv": {"laputa castello nel cielo", 1986},
		"Film Studio Ghibli/Laputa - Castello Nel Cielo (1986).mkv":     {"laputa castello nel cielo", 1986},
		"Studio Ghibli Complete Collection (1984-2023) (1080p BluRay x265 10-bit AAC) [WeSLeY]/9. Pom Poko (1994) (1080p BluRay x265 10-bit Eng 2.0 FLAC + Jap 2.0 FLAC) [WeSLeY].mkv":                                    {"pom poko", 1994},
		"[AnimeRG] Studio Ghibli Film Collection (Movies From 1984-2016) [1080p] [BD] [Multi-Audio] [Multi-Sub] [HEVC] [x265] [Batch] [pseudo]/[AnimeRG] The Wind Rises (2013) [MULTI-AUDIO] [1080p] [x265] [pseudo].mkv": {"the wind rises", 2013},
		"1917.2019.mkv":                 {"1917", 2019},
		"2001.A.Space.Odyssey.1968.mkv": {"2001 a space odyssey", 1968},
		"X.2.2003.2160p.mkv":            {"x 2", 2003},
		"Show.2024.01.mkv":              {},
		"Film.2008.2012.mkv":            {"film", 0},
		"No.Year.mkv":                   {"no year", 0},
	} {
		if got := movieFileKey(parseTorrentFilePath(name)); got != want {
			t.Errorf("%s: %v", name, got)
		}
	}
	for _, tc := range []struct {
		name  string
		files []torrentFile
		want  string
	}{
		{"boundary", []torrentFile{{Path: "A.2020.mkv", Size: maxFileSize + 1}, {Path: "B.2021.mkv", Size: minFileSize}}, "pp"},
		{"small", []torrentFile{{Path: "A.2020.mkv", Size: 1 << 30}, {Path: "B.2021.mkv", Size: minFileSize - 1}, {Path: "Extras/Sample.mkv", Size: 150 << 20}}, "m--"},
		{"possible episodes", []torrentFile{{Path: "Show.2024.01.mkv", Size: minFileSize}, {Path: "Show.2024.02.mkv", Size: minFileSize}}, "ff"},
		{"episode markers", []torrentFile{{Path: "A.2020.S01E01.mkv", Size: minFileSize}, {Path: "B.2021.1x02.mkv", Size: minFileSize}}, "ff"},
		{"movie and marker", []torrentFile{{Path: "One.2001.mkv", Size: minFileSize}, {Path: "Scene.E02.mkv", Size: minFileSize}}, "pf"},
		{"single episode", []torrentFile{{Path: "Show.S01E02.mkv", Size: minFileSize}}, "-"},
		{"multiple episodes", []torrentFile{{Path: "Show.S01E01E02.mkv", Size: minFileSize}, {Path: "Show.S01E03.mkv", Size: minFileSize}}, "--"},
		{"discs", []torrentFile{{Path: "A.2020.CD1.mkv", Size: minFileSize}, {Path: "A.2020.CD2.mkv", Size: minFileSize}}, "--"},
		{"year at start of filename", []torrentFile{{Path: "Film Studio Ghibli/(1986) Laputa - Castello Nel Cielo.mkv", Size: minFileSize}, {Path: "Film Studio Ghibli/Totoro (1988).mkv", Size: minFileSize}}, "pp"},
		{"yearless", []torrentFile{{Path: "A.mkv", Size: minFileSize}, {Path: "B.mkv", Size: minFileSize}}, "pp"},
		{"editions", []torrentFile{{Path: "A.2020.1080p.mkv", Size: minFileSize}, {Path: "A.2020.2160p.mkv", Size: minFileSize}}, "mm"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			classifyFiles(tc.files, media{Kind: movie, ImdbID: 1234}, movieKey{"a", 2020})
			got := ""
			for _, f := range tc.files {
				switch {
				case f.pending():
					got += "p"
				case f.Lookup == lookupReview && f.ImdbID == 0:
					got += "f"
				case f.ImdbID == 1234:
					got += "m"
				default:
					got += "-"
				}
			}
			if got != tc.want {
				t.Errorf("got %s want %s", got, tc.want)
			}
		})
	}
}

func TestEpisodeLikeMovieFilesNeedReviewIndividually(t *testing.T) {
	for _, name := range []string{"Movie.S01E02.mkv", "Movie.1x02.mkv", "Movie.E02.mkv", "Movie.1-02.mkv", "Movie.2024.01.mkv"} {
		t.Run(name, func(t *testing.T) {
			parent := media{Kind: movie, ImdbID: 1234}
			files := []torrentFile{{Path: "One.2001.mkv", Size: minFileSize}, {Path: name, Size: minFileSize}, {Path: "Two.2002.mkv", Size: minFileSize}}
			classifyFiles(files, parent, movieKey{})
			if !files[0].pending() || !files[2].pending() || files[1].Lookup != lookupReview || files[1].matches(parent) || files[1].ImdbID != 0 {
				t.Fatal(files)
			}
		})
	}
}

func TestEpisodeAssignmentSurvivesRestart(t *testing.T) {
	ctx := t.Context()
	db := t.TempDir() + "/files.db"
	store := testStore(t, db)
	parent := indexedTorrent{torrent: torrent{Hash: testHash, Name: "Show.S01E02", Size: 1 << 30, Seeds: 1}, ImdbID: 1234}
	if _, err := store.createTorrent(ctx, parent); err != nil {
		t.Fatal(err)
	}
	input := []cachedFile{{1, "Show.S01E02.mkv", minFileSize}, {2, "Show.S01E03E04.mkv", minFileSize}, {3, "Show.S01E05-E06.mkv", minFileSize}, {4, "Show.S01E02.srt", 123}, {5, "Show S02/E03.mkv", minFileSize}}
	target := media{Kind: series, ImdbID: 1234, Season: 1, Episode: 2}
	files, err := store.inventory(ctx, testHash, target, input)
	if err != nil || len(files) != 4 || !files[0].matches(target) || files[1].ImdbID != 0 || files[2].ImdbID != 0 || *files[3].Season != 2 {
		t.Fatal(files, err)
	}
	app := &server{store: store, keys: configSet("secret", false)}
	h := app.routes()
	url := "/api/torrents/" + testHash + "/files"
	request(t, h, "GET", url, "", "", 401)
	for _, body := range []string{`{"ids":[1],"imdbCode":"tt1234","episode":1}`, `{"ids":[1],"imdbCode":"tt1234","season":1,"episode":[2,3]}`, `{"ids":[1],"imdbCode":"tt1234","season":1,"episode":"2-3"}`, `{"ids":[1,2],"applyParent":true}`, `{"ids":[3],"imdbCode":"tt0001234"}`, `{"ids":[1]}`} {
		request(t, h, "PUT", url, "Bearer secret", body, 400)
	}
	request(t, h, "PUT", url, "Bearer secret", `{"ids":[999],"applyParent":true}`, 404)
	request(t, h, "PUT", url, "Bearer secret", `{"ids":[1],"imdbCode":"tt0001234","season":1,"episode":3}`, 200)
	parent.ImdbID = 5678
	if _, err = store.updateTorrent(ctx, parent); err != nil {
		t.Fatal(err)
	}
	if err = store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, db)
	files, err = store.inventory(ctx, testHash, target, input)
	if err != nil || files[0].matches(target) || files[0].ID != 1 {
		t.Fatal(files, err)
	}
	target.Episode = 3
	if !files[0].matches(target) {
		t.Fatal("episode edit lost")
	}
	rows, err := store.listTorrents(ctx, target.ImdbID, false)
	if err != nil || len(filterCandidates(enrichIndexed(rows, target), target)) != 1 {
		t.Fatal("parent metadata overrode edit", err)
	}
	if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{1, 4}, parent: true}); err != nil {
		t.Fatal(err)
	}
	files, err = readFiles(ctx, store.db, testHash)
	if err != nil || files[0].ImdbID != 5678 || *files[0].Episode != 3 || files[3].ImdbID != 5678 {
		t.Fatal(files, err)
	}
}

func TestCachedTotalsAndFileIdentity(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash, Size: 1234}}})
	_, err := store.db.Exec(`CREATE TABLE writes (size INTEGER); CREATE TRIGGER size_write AFTER UPDATE OF size ON indexed_torrent BEGIN INSERT INTO writes VALUES (new.size); END;`)
	if err != nil {
		t.Fatal(err)
	}
	var total string
	box := torBox{store: store, token: "box", upstream: testUpstream(func(r *http.Request) (int, string) {
		return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"size":%s,"files":[]}]}`, testHash, total)
	})}
	for _, total = range []string{"5000", "5000", "0", "-1", "3.5", "null", `"bad"`, "9223372036854775808"} {
		if _, err := box.cachedFiles(ctx, []string{testHash}); err != nil {
			t.Fatal(err)
		}
	}
	row, err := store.findTorrent(ctx, testHash)
	if err != nil || row.Size != 5000 || !row.LastCachedAt.Valid {
		t.Fatal(row, err)
	}
	var writes int
	if err := store.db.QueryRow("SELECT count(*) FROM writes").Scan(&writes); err != nil || writes != 1 {
		t.Fatal(writes, err)
	}
	for _, bad := range [][]cachedFile{{{1, "A.mkv", 100}, {2, "A.mkv", 100}}, {{1, "A.mkv", 100}, {1, "B.mkv", 101}}, {{-1, "A.mkv", 100}}, {{1, "", 100}}, {{1, "A.mkv", 0}}} {
		if identifyFiles(bad, true) != nil {
			t.Errorf("accepted ambiguous file %v", bad)
		}
	}
}

func TestEditionsAndUnprobedPending(t *testing.T) {
	ctx := t.Context()
	hash := strings.Repeat("b", 40)
	item := candidate{torrent: torrent{testHash, "Alpha.2001", 3 << 30, 1}}
	store := seedStreamStore(t, []candidate{item, {torrent: torrent{Hash: hash}}})
	target := media{Kind: movie, ImdbID: 1234}
	if _, err := store.inventory(ctx, hash, target, []cachedFile{{1, "One.2001.mkv", minFileSize}, {2, "Two.2002.mkv", minFileSize}}); err != nil {
		t.Fatal(err)
	}
	box := torBox{store: store, token: "box", upstream: testUpstream(func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "mylist") {
			return 200, `{"success":true,"data":[]}`
		}
		return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"name":"Alpha.2001.1080p.mkv","size":900000000},{"name":"Alpha.2001.2160p.mkv","size":2000000000}]}]}`, testHash)
	})}
	items, pending, err := box.streams(ctx, "", target, 2160, []candidate{item})
	if err != nil || !pending || len(items) != 2 || items[0].URL == items[1].URL || items[0].Name != "[⚡] 4K" {
		t.Fatal(items, pending, err)
	}
}

func TestEpisodeFileNames(t *testing.T) {
	target := media{Kind: series, Season: 1, Episode: 2, ImdbID: 1234}
	for _, name := range []string{"Show.S01E02.mkv", "Show.1x02.mp4", "Show Season 1 Episode 2.mp4", "Show S01/E02.avi", "Show.0102.mkv", "Show 02.mkv"} {
		files := []torrentFile{{Path: name, Size: minFileSize}}
		classifyFiles(files, target, movieKey{})
		if !files[0].matches(target) {
			t.Errorf("failed to identify %s", name)
		}
	}
	for _, name := range []string{"Show.S01E02E03.mkv", "Show.S01E02-E03.mkv", "Show.S01E02-03.mkv", "Show.S01E02+S01E03.mkv", "Show.1x02-1x03.mkv", "Show.S01E02 to E03.mkv"} {
		if !combinedEpisodes.MatchString(name) {
			t.Errorf("did not reject %s", name)
		}
	}
}

func TestInventoryRollbackAndDeletion(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	target := media{Kind: movie, ImdbID: 1234}
	file := cachedFile{1, "Movie.mkv", minFileSize}
	if _, err := store.inventory(ctx, testHash, target, []cachedFile{file, file}); err == nil {
		t.Fatal("accepted duplicate file")
	}
	if files, err := readFiles(ctx, store.db, testHash); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
	if _, err := store.inventory(ctx, testHash, target, []cachedFile{file}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec("DELETE FROM indexed_torrent WHERE hash=?", testHash); err != nil {
		t.Fatal(err)
	}
	if files, err := readFiles(ctx, store.db, testHash); err != nil || len(files) != 0 {
		t.Fatal(files, err)
	}
}
