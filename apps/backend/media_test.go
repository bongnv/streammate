package main

import (
	"errors"
	"fmt"
	"slices"
	"testing"
)

func TestParseMediaIDFormats(t *testing.T) {
	for _, test := range []struct {
		kind, id                   string
		season, episode, wantError int
	}{
		{movie, "tt0001234", 0, 0, 0},
		{series, "tt0001234:00:01", 0, 1, 0},
		{movie, "tmdb:603", 0, 0, 400},
		{series, "tmdb:42:1:2", 0, 0, 400},
		{series, "tt0001234:-1:2", 0, 0, 400},
		{movie, "tt0001234:1:2", 0, 0, 400},
		{movie, "tt9223372036854775808", 0, 0, 400},
	} {
		t.Run(test.kind+"/"+test.id, func(t *testing.T) {
			got, err := parseMedia(test.kind, test.id)
			if test.wantError != 0 {
				var failure *httpError
				if !errors.As(err, &failure) || failure.status != test.wantError {
					t.Fatalf("error = %v, want HTTP %d", err, test.wantError)
				}
				return
			}
			want := media{test.kind, "tt0001234", 1234, test.season, test.episode}
			if err != nil || got != want {
				t.Fatalf("media = %+v, %v, want %+v", got, err, want)
			}
		})
	}
}

func TestParseReleaseMetadata(t *testing.T) {
	for _, test := range []struct {
		name string
		want metadata
	}{
		{
			"Furiosa.A.Mad.Max.Saga.2024.MULTi.VF2.HDR.2160p.WEB.H265-FW",
			metadata{Title: "Furiosa.A.Mad.Max.Saga", YearFrom: 2024, YearTo: 2024, Source: sourceWeb, Resolution: 2160, Codec: 3, Color: 1, IsRemux: true},
		},
		{
			"Marry You (Korean : 결혼해YOU) - 2024 S01-E07,08",
			metadata{Title: "Marry You", YearFrom: 2024, YearTo: 2024, SeasonFrom: 1, SeasonTo: 1, EpisodeFrom: 7, EpisodeTo: 8},
		},
		{
			"Show 2004–2012 S04-S08 1080р Blu-ray Remux x264",
			metadata{Title: "Show", YearFrom: 2004, YearTo: 2012, SeasonFrom: 4, SeasonTo: 8, Source: sourceBluray, Resolution: 1080, Codec: 2, IsRemux: true},
		},
		{
			"Agatha All Along S01 2160p DSNP WEB-DL DV HDR H 265",
			metadata{Title: "Agatha All Along", SeasonFrom: 1, SeasonTo: 1, Source: sourceWeb, Resolution: 2160, Codec: 3, Color: 2, IsRemux: true},
		},
	} {
		t.Run(test.want.Title, func(t *testing.T) {
			if got := parseMetadata(test.name); got != test.want {
				t.Fatalf("metadata = %+v, want %+v", got, test.want)
			}
		})
	}
}

func TestFilterCandidatesForMovieAndEpisode(t *testing.T) {
	makeCandidate := func(hash, name string, size float64, seeds int64) candidate {
		return candidate{torrent: torrent{hash, name, size, seeds}, metadata: parseMetadata(name)}
	}
	streamable := makeCandidate("good", "Show S02E03 1080p", minFileSize, 3)
	items := []candidate{
		streamable,
		makeCandidate("good", "Duplicate S02E03 2160p", maxFileSize, 100),
		makeCandidate("wrong-season", "Show S03E03 2160p", minFileSize, 3),
		makeCandidate("wrong-episode", "Show S02E20 2160p", minFileSize, 3),
		makeCandidate("pack", "Show S01-S03 1080p", maxTorrentSize, 3),
		makeCandidate("cam", "Show S02E03 HDCAM 2160p", minFileSize, 3),
		makeCandidate("3d", "Show S02E03 3D 2160p", minFileSize, 3),
		makeCandidate("tiny", "Show S02E03 1080p", minFileSize-1, 3),
		makeCandidate("huge", "Show S02E03 1080p", maxTorrentSize+1, 3),
		makeCandidate("dead", "Show S02E03 1080p", minFileSize, 0),
	}
	got := filterCandidates(items, media{Kind: series, Season: 2, Episode: 3})
	if len(got) != 2 || got[0] != streamable || got[1].Hash != "pack" {
		t.Fatalf("episode candidates = %+v", got)
	}

	movies := []candidate{
		makeCandidate("maximum", "Movie 2024 2160p", maxFileSize, 5),
		makeCandidate("oversize", "Movie 2024 2160p", maxFileSize+1, 5),
	}
	got = filterCandidates(movies, media{Kind: movie})
	if !slices.Equal(got, movies[:1]) {
		t.Fatalf("movie candidates = %+v", got)
	}
}

func TestMergeCandidatesKeepsBestKnownFields(t *testing.T) {
	merged := mergeCandidates([]candidate{
		{torrent: torrent{"example", "Show", minFileSize + 42, 8}, metadata: metadata{Title: "Show"}},
		{torrent: torrent{"example", "Show 2160p", minFileSize, 1001}, metadata: metadata{Title: "Show", Resolution: 2160}},
		{torrent: torrent{"tiny", "Tiny release", minFileSize - 1, 50}},
	})
	if len(merged) != 1 || merged[0].Name != "Show 2160p" || merged[0].Resolution != 2160 ||
		merged[0].Size != minFileSize+42 || merged[0].Seeds != 999 {
		t.Fatalf("merged candidates = %+v", merged)
	}
}

func TestCompareCandidateOrdersCacheChecks(t *testing.T) {
	item := func(name string, cachedAt, checkedAt, seeds int64) candidate {
		return candidate{torrent: torrent{Name: name, Seeds: seeds}, metadata: parseMetadata(name), LastCachedAt: cachedAt, LastCheckedAt: checkedAt}
	}
	items := []candidate{
		item("Example 1080p", 300, 300, 50),
		item("Example 2160p", 0, 0, 90),
		item("Example 2160p", 100, 100, 10),
		item("Example 2160p HDR", 0, 200, 1),
		item("Example 2160p", 100, 100, 40),
		item("Example 2160p HDR", 50, 50, 1),
		item("Example 2160p", 150, 150, 1),
		item("Example 2160p HDR", 0, 0, 99),
		item("Example 1080p", 300, 500, 99),
	}
	slices.SortStableFunc(items, func(a, b candidate) int { return compareCandidate(a, b, movie) })
	var got []string
	for _, c := range items {
		got = append(got, fmt.Sprintf("%s/%d/%d/%d", c.Name, c.LastCachedAt, c.LastCheckedAt, c.Seeds))
	}
	want := []string{
		// Seen cached: best quality, then most recently cached, then most seeds.
		"Example 2160p HDR/50/50/1",
		"Example 2160p/150/150/1",
		"Example 2160p/100/100/40",
		"Example 2160p/100/100/10",
		// Never checked at the same resolution.
		"Example 2160p HDR/0/0/99",
		"Example 2160p/0/0/90",
		// Lower resolution comes after every 4K torrent that is not a known miss.
		"Example 1080p/300/300/50",
		// Known misses come last.
		"Example 2160p HDR/0/200/1",
		"Example 1080p/300/500/99",
	}
	if !slices.Equal(got, want) {
		t.Errorf("order = %v, want %v", got, want)
	}
}
