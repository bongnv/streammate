package main

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestEpisodeFilenameTakesPriority(t *testing.T) {
	target := media{Kind: series, ImdbID: 1234}
	for _, tc := range []struct {
		path            string
		season, episode int
	}{
		{"Show.S01E01-E10/Show.S01E07.mkv", 1, 7},
		{"Show.S01E01-E10/Show.S02E04.mkv", 2, 4},
		{"Show.S02E01-E10/E03.mkv", 2, 3},
		{"Season 2/E04.mkv", 2, 4},
		{"Show.S01E01-E10/Untitled.mkv", 0, 0},
		{"Show.S01E01 - Show.S01E02.mkv", 0, 0},
	} {
		t.Run(tc.path, func(t *testing.T) {
			files := []torrentFile{{Path: tc.path, Size: minFileSize}}
			classifyFiles(files, target, movieKey{})
			f := files[0]
			if tc.episode == 0 {
				if f.ImdbID != 0 {
					t.Errorf("unexpected mapping: %+v", f)
				}
				return
			}
			target.Season, target.Episode = tc.season, tc.episode
			if !f.matches(target) {
				t.Errorf("expected S%dE%d: %+v", tc.season, tc.episode, f)
			}
		})
	}
}

func TestEpisodeTitlesDoNotChangeSeries(t *testing.T) {
	store := seedStreamStore(t, []candidate{{torrent: torrent{testHash, "Show.S01.1080p", 3 << 30, 1}}})
	target := media{Kind: series, ImdbID: 1234, Season: 1, Episode: 1}
	input := []cachedFile{
		{1, "Pilot.S01E01.mkv", minFileSize},
		{2, "The.Return.S01E02.mkv", minFileSize},
		{3, "Show.S01E03.The.Finale.mkv", minFileSize},
	}
	files, err := store.inventory(t.Context(), testHash, target, input)
	if err != nil || len(files) != len(input) {
		t.Fatal(files, err)
	}
	for i, f := range files {
		target.Episode = i + 1
		if !f.matches(target) || f.pending() {
			t.Errorf("expected parent series episode %d without lookup: %+v", target.Episode, f)
		}
	}
}

func TestKnownEpisodeFilteringBeforeProbeBudget(t *testing.T) {
	ctx := t.Context()
	target := media{Kind: series, Season: 1, Episode: 2, ImdbID: 1234}
	const count = cacheBatchRounds*cacheBatchSize + 1
	items := make([]candidate, count)
	for i := range items {
		items[i] = candidate{torrent: torrent{fmt.Sprintf("%040x", i+1), "Show.S01E01.1080p", 1 << 30, 1}}
	}
	wanted := items[count-1].Hash
	store := seedStreamStore(t, items)
	// These files came from recent cache hits, not manually reset cooldowns.
	hashes := make([]string, len(items))
	for i, item := range items {
		hashes[i] = item.Hash
	}
	if err := store.markChecked(ctx, hashes, hashes, nil); err != nil {
		t.Fatal(err)
	}
	// Only the last torrent was corrected to episode two. All names still say episode one.
	_, err := store.db.Exec(`INSERT INTO torrent_file (hash,path,size,imdb_id,season,episode)
 SELECT hash,'Show.S01E01.mkv',size,imdb_id,1,CASE WHEN hash=? THEN 2 ELSE 1 END FROM indexed_torrent`, wanted)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := store.listTorrents(ctx, target.ImdbID, false)
	if err != nil {
		t.Fatal(err)
	}
	candidates := candidatesFromIndex(rows, target)
	var checked []string
	box := torBox{store: store, token: "box", upstream: testUpstream(func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "mylist") {
			return 200, `{"success":true,"data":[]}`
		}
		checked = append(checked, r.URL.Query()["hash"]...)
		return 200, fmt.Sprintf(`{"success":true,"data":[{"hash":%q,"files":[{"id":1,"name":"Show.S01E01.mkv","size":1073741824}]}]}`, wanted)
	})}
	streams, _, err := box.streams(ctx, "", target, 2160, candidates)
	if err != nil || len(streams) != 1 || !slices.Equal(checked, []string{wanted}) {
		t.Fatalf("checked %d hashes, got %d streams: %v", len(checked), len(streams), err)
	}
}

func TestNumberedSeriesFiles(t *testing.T) {
	for _, tc := range []struct {
		torrent, file              string
		requested, season, episode int
	}{
		{"Show", "1. Pilot.mkv", 1, 1, 1},
		{"Show", "01 - Pilot.mkv", 4, 4, 1},
		{"Show.S02", "03 Pilot.mkv", 1, 2, 3},
		{"Show Season 3", "Show - 04 - The Return.mkv", 1, 3, 4},
		{"Show.Complete", "Season 2/05. Part 2.mkv", 1, 2, 5},
		{"Show.S03", "02.mkv", 1, 3, 2},
		{"Show.S02", "E03.mkv", 1, 2, 3},
		{"Chernobyl", "1. 1-23-45.mkv", 1, 1, 1},
		{"Show", "02. Room 101.mkv", 1, 1, 2},
		{"Show", "01. Show.S02E03.mkv", 1, 2, 3},
		{"Show.S01-S03", "01. Pilot.mkv", 1, 0, 0},
		{"Show.S01-S03", "Season 3/01. Pilot.mkv", 1, 3, 1},
		{"Mind Your Language", "Mind Your Language/Series 2/Episode 01 - All Present If Not Correct.avi", 1, 2, 1},
		{"Show", "Season 2/Episode 03 - Return.mkv", 1, 2, 3},
		{"Show", "Series 2/E03 - Return.mkv", 1, 2, 3},
		{"Show", "Season 1/Series 2-3/Episode 01 - Unknown season.mkv", 1, 0, 0},
		{"Show", "Series 2/Episode 01 and Episode 02 - Double.avi", 1, 0, 0},
		{"Show", "Episode 01 - Unknown season.mkv", 1, 0, 0},
		{"Show", "01. Pilot.S01E01E02.mkv", 1, 0, 0},
		{"Show", "01 - 02 - Double.mkv", 1, 0, 0},
		{"Show", "Extras/01. Preview.mkv", 1, 0, 0},
		{"Show", "2020. Pilot.1080p.mkv", 1, 0, 0},
		{"Show", "Show Part 3 Finale.mkv", 1, 0, 0},
	} {
		t.Run(tc.file, func(t *testing.T) {
			store := seedStreamStore(t, []candidate{{torrent: torrent{testHash, tc.torrent, 1 << 30, 1}}})
			target := media{Kind: series, ImdbID: 1234, Season: tc.requested, Episode: 9}
			files, err := store.inventory(t.Context(), testHash, target, []cachedFile{{1, tc.file, minFileSize}})
			if err != nil || len(files) != 1 || files[0].pending() {
				t.Fatal(files, err)
			}
			f := files[0]
			if tc.episode == 0 {
				if f.ImdbID != 0 {
					t.Fatalf("unexpected assignment S%dE%d", *f.Season, *f.Episode)
				}
				return
			}
			target.Season, target.Episode = tc.season, tc.episode
			if !f.matches(target) {
				t.Fatalf("expected S%dE%d: %+v", tc.season, tc.episode, f)
			}
		})
	}
}

func TestNumberedTitlesDoNotHideOtherEpisodes(t *testing.T) {
	for _, other := range []string{"Show 02.mkv", "102. Return.mkv", "Show.S01E02.mkv"} {
		files := []torrentFile{{Path: "1. Pilot.mkv", Size: minFileSize}, {Path: other, Size: minFileSize}}
		target := media{Kind: series, ImdbID: 1234, Season: 1}
		classifyFiles(files, target, movieKey{})
		for i, f := range files {
			target.Episode = i + 1
			if !f.matches(target) {
				t.Errorf("with %s: missing episode %d", other, target.Episode)
			}
		}
	}
}

func TestUnassignedSeriesVideosEnterReview(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{testHash, "Show", 1 << 30, 1}}})
	target := media{Kind: series, ImdbID: 1234, Season: 2, Episode: 1}
	cached := []cachedFile{
		{1, "Pilot.avi", minFileSize},
		{2, "Show.S02E02.mkv", minFileSize},
		{3, "Extras/Interview.mkv", minFileSize},
		{4, "Show.S02E03E04.mkv", minFileSize},
		{5, "Small.mkv", minFileSize - 1},
		{6, "Oversize.mkv", maxFileSize + 1},
		{7, "Season 3/Series 2/Episode 05.mkv", minFileSize},
		{8, "Mind your Language Season 4/Mind Your Language 2 2 6-8 3 1 _PocketPC.avi", minFileSize},
		{9, "Season 4/Show 4-08.avi", minFileSize},
	}
	files, err := store.inventory(ctx, testHash, target, cached)
	if err != nil || len(files) != len(cached) {
		t.Fatalf("inventory = %v, %v", files, err)
	}
	for i, want := range []lookupState{lookupReview, lookupNone, lookupNone, lookupNone, lookupNone, lookupNone, lookupReview, lookupReview, lookupNone} {
		if f := files[i]; f.Lookup != want || (f.ImdbID != 0) != (i == 1 || i == 8) {
			t.Errorf("file %q assigned to %d with lookup state %d; want state %d and only unambiguous episodes assigned", f.Path, f.ImdbID, f.Lookup, want)
		}
	}
	if !files[8].matches(media{Kind: series, ImdbID: target.ImdbID, Season: 4, Episode: 8}) {
		t.Errorf("matching season and dashed episode should be assigned: %+v", files[8])
	}
	if rows, err := store.reviewTorrents(ctx); err != nil || len(rows) != 1 || rows[0].FallbackCount != 3 {
		t.Fatalf("review queue = %v, %v; want three unassigned series videos", rows, err)
	}
	if err := store.editFiles(ctx, testHash, fileEdit{ids: []int64{files[0].ID}}); err != nil {
		t.Fatal(err)
	}
	files, err = store.inventory(ctx, testHash, target, append(cached, cachedFile{10, "Another title.avi", minFileSize}))
	if err != nil || len(files) != 10 || files[0].Lookup != lookupNone || files[9].Lookup != lookupReview {
		t.Fatalf("cache expansion should flag new videos only and preserve the clear: %v, %v", files, err)
	}
}

func TestDatesAreNotEpisodeNumbers(t *testing.T) {
	for _, tc := range []struct {
		path            string
		season, episode int
	}{
		{"Show.01-02-27.avi", 0, 0},
		{"Season 4/2027-01-02.avi", 0, 0},
		{"Season 4/Show_01-02-2027_01-03-27.avi", 0, 0},
		{"Season 4/Show.01-02-27.1080p.avi", 0, 0},
		{"Show.S02E03.01-02-27.avi", 2, 3},
		{"Show.S02E03-01-02-27.avi", 2, 3},
		{"Season 4/Show 4-08.avi", 4, 8},
		{"Season 4/Show.01-02-27.4-08.avi", 4, 8},
		{"Season 4/03. Show.01-02-27.avi", 4, 3},
	} {
		t.Run(tc.path, func(t *testing.T) {
			files := []torrentFile{{Path: tc.path, Size: minFileSize}}
			target := media{Kind: series, ImdbID: 1234, Season: 4}
			classifyFiles(files, target, movieKey{})
			f := files[0]
			if tc.episode == 0 {
				if f.ImdbID != 0 || f.Lookup != lookupReview {
					t.Fatalf("expected an unassigned file marked for review, got %+v", f)
				}
				return
			}
			target.Season, target.Episode = tc.season, tc.episode
			if !f.matches(target) {
				t.Fatalf("expected S%02dE%02d, got %+v", tc.season, tc.episode, f)
			}
		})
	}
}
