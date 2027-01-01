package main

import (
	"errors"
	"fmt"
	"slices"
	"strings"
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
			metadata{Title: "Furiosa.A.Mad.Max.Saga", YearFrom: 2024, YearTo: 2024, Source: sourceWeb, Resolution: 2160, Codec: 3, Color: 1, IsRemux: true, Group: "FW"},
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
			"House of the Dragon S03E01 REPACK 1080p AMZN WEB-DL DDP5 1 Atmos H 264-FLUX",
			metadata{Title: "House of the Dragon", SeasonFrom: 3, SeasonTo: 3, EpisodeFrom: 1, EpisodeTo: 1, Source: sourceWeb, Resolution: 1080, Codec: 2, IsRemux: true,
				Audio: audioDDPlus, Atmos: true, Group: "FLUX"},
		},
		{
			"House of the Dragon S03E01 REPACK 2160p HMAX WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX [ UIndex org ]",
			metadata{Title: "House of the Dragon", SeasonFrom: 3, SeasonTo: 3, EpisodeFrom: 1, EpisodeTo: 1, Source: sourceWeb, Resolution: 2160, Codec: 3, Color: 2, IsRemux: true,
				Audio: audioDDPlus, Atmos: true, Group: "FLUX"},
		},
		{
			"www.UIndex.org - House of the Dragon S03E02 Queens Landing REPACK 2160p HMAX WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX",
			metadata{Title: "House of the Dragon", SeasonFrom: 3, SeasonTo: 3, EpisodeFrom: 2, EpisodeTo: 2, Source: sourceWeb, Resolution: 2160, Codec: 3, Color: 2, IsRemux: true,
				Audio: audioDDPlus, Atmos: true, Group: "FLUX"},
		},
		{
			"House.of.the.Dragon.S03E04.MULTi.720p.AMZN.WEB-DL.H.264.DDP5.1.Atmos-K83.mkv",
			metadata{Title: "House.of.the.Dragon", SeasonFrom: 3, SeasonTo: 3, EpisodeFrom: 4, EpisodeTo: 4, Source: sourceWeb, Resolution: 720, Codec: 2, IsRemux: true,
				Audio: audioDDPlus, Atmos: true, Group: "K83"},
		},
		{
			"House.of.the.Dragon.S03E01.1080p.HEVC.x265-MeGusta[EZTVx.to].mkv",
			metadata{Title: "House.of.the.Dragon", SeasonFrom: 3, SeasonTo: 3, EpisodeFrom: 1, EpisodeTo: 1, Resolution: 1080, Codec: 3, Group: "MeGusta"},
		},
		{
			"Agatha All Along S01 2160p DSNP WEB-DL DV HDR H 265",
			metadata{Title: "Agatha All Along", SeasonFrom: 1, SeasonTo: 1, Source: sourceWeb, Resolution: 2160, Codec: 3, Color: 2, IsRemux: true},
		},
	} {
		t.Run(test.want.Title, func(t *testing.T) {
			if got := parseTorrentName(test.name).metadata; got != test.want {
				t.Fatalf("metadata = %+v, want %+v", got, test.want)
			}
		})
	}
}

func TestTorrentNameAndFilePathShareReleaseRules(t *testing.T) {
	for _, tc := range []struct {
		name, title string
		year        int
	}{
		{"(1986) Laputa - Castello Nel Cielo 1080p", "Laputa - Castello Nel Cielo", 1986},
		{"Laputa [1986] Castello Nel Cielo 1080p", "Laputa Castello Nel Cielo", 1986},
		{"Laputa - Castello Nel Cielo (1986) 1080p", "Laputa - Castello Nel Cielo", 1986},
		{"[2019] 1917 1080p", "1917", 2019},
		{"Pom Poko (1994) (1080p BluRay x265)", "Pom Poko", 1994},
		{"Pom Poko (1994) [ 1080p BluRay x265 ]", "Pom Poko", 1994},
		{"[AnimeRG] The Wind Rises (2013) [MULTI-AUDIO] [1080p] [x265] [pseudo]", "The Wind Rises", 2013},
		{"[AnimeRG] Whisper of the Heart (1995) If You Listen Closely [MULTI-AUDIO] [1080p] [x265] [pseudo]", "Whisper of the Heart If You Listen Closely", 1995},
		{"1917 1080p", "1917", 0},
		{"Film (1986) [1990] 1080p", "Film", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			name := parseTorrentName(tc.name).metadata
			file := parseTorrentFilePath("Movie Pack/" + tc.name + ".MKV")
			if name.Title != tc.title || name.YearFrom != tc.year || name.YearTo != tc.year || name.Resolution != 1080 || file.metadata != name || file.extension != ".mkv" {
				t.Fatalf("torrent: %+v; file: %+v", name, file)
			}
		})
	}
}

func TestTorrentFilePathSeparatesDottedTrackFromTitle(t *testing.T) {
	for _, tc := range []struct {
		name, title string
		track, year int
	}{
		{"Studio Ghibli Complete Collection (1984-2023) (1080p BluRay x265 10-bit AAC) [WeSLeY]/9. Pom Poko (1994) (1080p BluRay x265 10-bit Eng 2.0 FLAC + Jap 2.0 FLAC) [WeSLeY].mkv", "Pom Poko", 9, 1994},
		{"Pack/09. Pom Poko (1994).mkv", "Pom Poko", 9, 1994},
		{"Pack/9.Pom Poko (1994).mkv", "9.Pom Poko", 9, 1994},
		{"Pack/9.mkv", "9", 9, 0},
		{"Pack/1917 (2019).mkv", "1917", -1, 2019},
		{"Pack/12 Angry Men (1957).mkv", "12 Angry Men", 12, 1957},
	} {
		t.Run(tc.name, func(t *testing.T) {
			file := parseTorrentFilePath(tc.name)
			track := -1
			if file.track != nil {
				track = *file.track
			}
			if file.Title != tc.title || track != tc.track || file.YearFrom != tc.year || file.YearTo != tc.year {
				t.Fatalf("title=%q, track=%d, years=%d–%d; want title=%q, track=%d, year=%d", file.Title, track, file.YearFrom, file.YearTo, tc.title, tc.track, tc.year)
			}
		})
	}
}

func TestTorrentFilePathEvidence(t *testing.T) {
	file := parseTorrentFilePath("Show/Season 2/Extras/05. Episode Title CD1.mkv")
	if file.track == nil || *file.track != 5 || file.episode.present || file.season != (seasonNumber{2, true}) || !file.extra || !file.split {
		t.Fatalf("file evidence: %+v", file)
	}
	file = parseTorrentFilePath("Show/Season 2/E05.mkv")
	if file.season != (seasonNumber{2, true}) || !file.episode.present || file.episode.number != 5 {
		t.Fatalf("folder season: %+v", file)
	}
	file = parseTorrentFilePath("Show/Season 2/Show.S03E01-E03.mkv")
	if file.season != (seasonNumber{3, true}) || !file.multipleEpisodes || file.EpisodeFrom != 1 || file.EpisodeTo != 3 {
		t.Fatalf("episode range: %+v", file)
	}
	file = parseTorrentFilePath("Show/Season 2/Show.S00E01.mkv")
	if file.season != (seasonNumber{0, true}) || file.multipleEpisodes {
		t.Fatalf("special: %+v", file)
	}
}

func TestParseReleaseGroup(t *testing.T) {
	for _, test := range []struct{ name, want string }{
		{"Movie.2020.1080p.BluRay.x264-SPARKS", "SPARKS"},
		{"Movie.2020.1080p.BluRay.x264-SPARKS.mkv", "SPARKS"},
		{"Folder/Movie.2020.2160p.WEB-DL.DDP5.1.Atmos.H.265-FLUX.mkv", "FLUX"},
		{"Show.S01E01.720p.HDTV.x264-ETHEL[eztv].mkv", "ETHEL"},
		{"Movie.2021.1080p.WEBRip.x264.AAC5.1-[YTS.MX].mp4", "YTS.MX"},
		{"Example.2021.1080p.WEBRip.x264.2.0-YTS", "YTS"},
		{"Spider-Man: No Way Home.2021.1080p.WEBRip.x264.5.1-YTS", "YTS"},
		{"Movie.2020.x265-HEVC-PSA", "PSA"},
		{"Movie (2021) [1080p] [WEBRip] [5.1] [YTS.MX]", ""},
		{"Movie.2020.1080p.WEB-DL", ""},
		{"Movie.2020.1080p.Blu-ray", ""},
		{"Movie.2020.1080p.WEB-Rip", ""},
		{"Movie.2020.1080p.BluRay.DTS-HD", ""},
		{"Movie.2020.1080p.BluRay.DTS-X", ""},
		{"Movie.2020.1080p.DL-Mux", ""},
		{"Movie.2020.BluRay-1080p", ""},
		{"Movie.2020.1080p-x265", ""},
		{"Movie.2020.1080p.Part-2", ""},
		{"Show.2020.S01.E01-02", ""},
		{"Ant-Man.mkv", ""},
		{"Movie 2020 1080p", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := parseTorrentName(test.name).metadata.Group; got != test.want {
				t.Fatalf("group = %q, want %q", got, test.want)
			}
		})
	}
}

func TestKnownReleaseGroupCredits(t *testing.T) {
	for _, tc := range []struct{ name, want string }{
		{"Studio Ghibli Complete Collection (1984-2023) (1080p BluRay x265 10-bit AAC) [WeSLeY]/9. Pom Poko (1994) (1080p BluRay x265 10-bit Eng 2.0 FLAC + Jap 2.0 FLAC) [WeSLeY].mkv", "WeSLeY"},
		{"[AnimeRG] Studio Ghibli Film Collection (Movies From 1984-2016) [1080p] [BD] [Multi-Audio] [Multi-Sub] [HEVC] [x265] [Batch] [pseudo]/[AnimeRG] The Wind Rises (2013) [MULTI-AUDIO] [1080p] [x265] [pseudo].mkv", "pseudo"},
		{"[AnimeRG] Movie [x265] [Multi-Audio] [Batch] [eztv]", "AnimeRG"},
		{"(wesley) Movie 1080p", "WeSLeY"},
		{"Movie ( PSEUDO )", "pseudo"},
		{"[AnimeRG] Movie (PSEUDO) 1080p-FLUX", "FLUX"},
		{"[AnimeRG] Movie 1080p-[NEWGROUP] [pseudo]", "NEWGROUP"},
		{"Movie 1080p [SomeoneElse] [x265] [Batch] [eztv]", ""},
		{"Movie pseudo (pseudo encoding) [notAnimeRG]", ""},
		{"(pseudo] Movie 1080p", ""},
		{"[AnimeRG] Pack/Movie 1080p.mkv", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseTorrentFilePath(tc.name).Group; got != tc.want {
				t.Errorf("file group = %q, want %q", got, tc.want)
			}
			if torrent, _, hasFolder := strings.Cut(tc.name, "/"); hasFolder {
				want := tc.want
				if want == "" {
					want = "AnimeRG"
				}
				if got := parseTorrentName(torrent).Group; got != want {
					t.Errorf("torrent group = %q, want %q", got, want)
				}
			} else if got := parseTorrentName(tc.name).Group; got != tc.want {
				t.Errorf("torrent group = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestParseAudio(t *testing.T) {
	for _, test := range []struct {
		name  string
		audio int
		atmos bool
	}{
		{"Movie.2020.1080p.WEBRip.x264.AAC5.1-[YTS.MX]", audioAAC, false},
		{"Movie.2020.1080p.WEB.Opus.x265", audioOpus, false},
		{"Movie.2020.1080p.BluRay.AC3.x264", audioDD, false},
		{"Movie.2020.1080p.WEB-DL.DD5.1.H.264", audioDD, false},
		{"Movie.2020.2160p.WEB-DL.DDP5.1.Atmos.H.265", audioDDPlus, true},
		{"Movie.2020.2160p.WEB-DL.DD+ 5.1", audioDDPlus, false},
		{"Movie.2020.2160p.WEB-DL.DDPA5.1.H.265", audioDDPlus, true},
		{"Movie.2020.1080p.BluRay.DTS.x264", audioDTS, false},
		{"Movie.2020.1080p.BluRay.FLAC.2.0.x264", audioFLAC, false},
		{"Movie.2020.1080p.BluRay.DTS-HD.MA.5.1.x264", audioDTSHD, false},
		{"Movie.2020.2160p.BluRay.TrueHD.7.1.Atmos.x265", audioTrueHD, true},
		{"Movie.2020.2160p.BluRay.DTS-X.7.1.x265", audioDTSX, false},
		{"Movie.2020.2160p.BluRay.DTS.x265", audioDTS, false},
		{"Movie.2020.1080p.BluRay.x264", audioUnknown, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := parseTorrentName(test.name).metadata; got.Audio != test.audio || got.Atmos != test.atmos {
				t.Fatalf("audio = %d, atmos = %v, want %d, %v", got.Audio, got.Atmos, test.audio, test.atmos)
			}
		})
	}
}

func TestParseTitleWithoutSitePrefix(t *testing.T) {
	for _, test := range []struct{ name, want string }{
		{"www.UIndex.org - House of the Dragon S03E02 2160p", "House of the Dragon"},
		{"[ www.Torrenting.com ] - Movie Name 2020 1080p", "Movie Name"},
		{"[www.Site.com] - Movie Name 2020 1080p", "Movie Name"},
		{"Movie - Part One 2020 1080p", "Movie - Part One"},
		{"www.Site.com Movie 2020 1080p", "www.Site.com Movie"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if got := parseTorrentName(test.name).metadata.Title; got != test.want {
				t.Fatalf("title = %q, want %q", got, test.want)
			}
		})
	}
}

func TestAudioDoesNotEndTitle(t *testing.T) {
	if got := parseTorrentName("Magnum Opus 2020 1080p").metadata.Title; got != "Magnum Opus" {
		t.Fatalf("title = %q", got)
	}
}

func TestFilterCandidatesForMovieAndEpisode(t *testing.T) {
	makeCandidate := func(hash, name string, size float64, seeds int64) candidate {
		return candidate{torrent: torrent{hash, name, size, seeds}, metadata: parseTorrentName(name).metadata}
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
	if !slices.Equal(got, movies) {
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
	item := func(name string, cachedAt, seeds int64) candidate {
		return candidate{torrent: torrent{Name: name, Seeds: seeds}, metadata: parseTorrentName(name).metadata, LastCachedAt: cachedAt}
	}
	items := []candidate{
		item("Example 1080p", 300, 50),
		item("Example 2160p", 0, 90),
		item("Example 2160p", 100, 10),
		item("Example 2160p HDR", 0, 1),
		item("Example 2160p", 100, 40),
		item("Example 2160p HDR", 50, 1),
		item("Example 2160p", 150, 1),
		item("Example 2160p HDR", 0, 99),
		item("Example 1080p", 300, 99),
	}
	slices.SortStableFunc(items, func(a, b candidate) int { return compareCandidate(a, b, movie) })
	var got []string
	for _, c := range items {
		got = append(got, fmt.Sprintf("%s/%d/%d", c.Name, c.LastCachedAt, c.Seeds))
	}
	want := []string{
		// Seen cached: best quality, then most recently cached, then most seeds.
		"Example 2160p HDR/50/1",
		"Example 2160p/150/1",
		"Example 2160p/100/40",
		"Example 2160p/100/10",
		// Never checked at the same resolution.
		"Example 2160p HDR/0/99",
		"Example 2160p HDR/0/1",
		"Example 2160p/0/90",
		// Lower resolution comes after every 4K torrent in the same tier.
		"Example 1080p/300/99",
		"Example 1080p/300/50",
	}
	if !slices.Equal(got, want) {
		t.Errorf("order = %v, want %v", got, want)
	}
}
