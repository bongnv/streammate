package main

import (
	"cmp"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	movie          = "movie"
	series         = "series"
	minFileSize    = 100 << 20
	maxFileSize    = 20 << 30
	maxTorrentSize = 200 << 30
)

type media struct {
	Kind, ImdbCode  string
	ImdbID          int64
	Season, Episode int
}

type torrent struct {
	Hash, Name string
	Size       float64
	Seeds      int64
}

type candidate struct {
	torrent
	metadata
	LastCachedAt int64
}

type metadata struct {
	Title                            string
	YearFrom, YearTo                 int
	SeasonFrom, SeasonTo             int
	EpisodeFrom, EpisodeTo           int
	Source, Resolution, Codec, Color int
	Audio                            int
	Is3D, IsRemux, Atmos             bool
	// Group is the release group, such as FLUX in "...x264-FLUX".
	Group string
}

const (
	sourceUnknown = iota
	sourceCam
	sourceTS
	sourceScr
	sourceHDTV
	sourceDVD
	sourceWeb
	sourceBluray
)

// Audio codecs, in the order their rules apply. When a name lists several,
// the last matching rule wins. The order is not a quality ranking.
const (
	audioUnknown = iota
	audioAAC
	audioOpus
	audioDD
	audioDDPlus
	audioDTS
	audioFLAC
	audioDTSHD
	audioTrueHD
	audioDTSX
)

var (
	digits      = regexp.MustCompile(`^\d+$`)
	imdbPattern = regexp.MustCompile(`^tt\d+$`)
	hashPattern = regexp.MustCompile(`^[a-f0-9]{40}$`)
)

// parseMedia reads a Stremio IMDb ID: tt123 for movies, tt123:1:2 for episodes.
func parseMedia(kind, id string) (media, error) {
	result := media{Kind: kind}
	invalid := problem(400, "invalid mediaId")
	parts := strings.Split(id, ":")
	if (kind == movie && len(parts) != 1) || (kind == series && len(parts) != 3) {
		return result, invalid
	}
	if kind == series {
		season, e1 := strconv.Atoi(parts[1])
		episode, e2 := strconv.Atoi(parts[2])
		if e1 != nil || e2 != nil || !digits.MatchString(parts[1]) || !digits.MatchString(parts[2]) {
			return result, invalid
		}
		result.Season, result.Episode = season, episode
	}
	result.ImdbCode = parts[0]
	if !imdbPattern.MatchString(result.ImdbCode) {
		return result, invalid
	}
	var err error
	result.ImdbID, err = strconv.ParseInt(result.ImdbCode[2:], 10, 64)
	if err != nil {
		return result, invalid
	}
	return result, nil
}

func integer(value string) int {
	n, _ := strconv.Atoi(value)
	return n
}

func metadataMatches(m metadata, target media) bool {
	if m.Is3D || (m.Source >= sourceCam && m.Source <= sourceScr) {
		return false
	}
	return target.Kind == movie || ((m.SeasonFrom == 0 || m.SeasonFrom <= target.Season) &&
		(m.SeasonTo == 0 || m.SeasonTo >= target.Season) &&
		(m.EpisodeFrom == 0 || m.EpisodeFrom <= target.Episode) &&
		(m.EpisodeTo == 0 || m.EpisodeTo >= target.Episode))
}

func filterCandidates(items []candidate, target media) []candidate {
	seen := make(map[string]bool, len(items))
	out := make([]candidate, 0, len(items))
	for _, item := range items {
		if seen[item.Hash] {
			continue
		}
		if item.Seeds >= 1 && item.Size >= minFileSize && item.Size <= maxTorrentSize &&
			metadataMatches(item.metadata, target) {
			seen[item.Hash] = true
			out = append(out, item)
		}
	}
	return out
}

func compareHDRAndCodec(a, b metadata) int {
	return cmp.Or(
		cmp.Compare(hdr(b.Color), hdr(a.Color)),
		cmp.Compare(b.Codec, a.Codec),
	)
}

// comparePack puts series releases that cover more episodes first: unknown
// seasons, then wider season ranges, unknown episodes and wider episode
// ranges. It does not order movies.
func comparePack(a, b metadata, kind string) int {
	if kind != series {
		return 0
	}
	return cmp.Or(
		cmp.Compare(unknown(b.SeasonFrom), unknown(a.SeasonFrom)),
		cmp.Compare(b.SeasonTo-b.SeasonFrom, a.SeasonTo-a.SeasonFrom),
		cmp.Compare(unknown(b.EpisodeFrom), unknown(a.EpisodeFrom)),
		cmp.Compare(b.EpisodeTo-b.EpisodeFrom, a.EpisodeTo-a.EpisodeFrom),
	)
}

func hdr(color int) int {
	if color > 0 {
		return 1
	}
	return 0
}

func unknown(value int) int {
	if value == 0 {
		return 1
	}
	return 0
}

// Rank by quality within each probe priority. nextProbeBatch applies the
// current cooldown and defers both kinds of recheck after this sort.
func compareCandidate(a, b candidate, kind string) int {
	if a.Resolution != b.Resolution {
		return cmp.Compare(b.Resolution, a.Resolution)
	}
	if seenA, seenB := a.LastCachedAt > 0, b.LastCachedAt > 0; seenA != seenB {
		if seenA {
			return -1
		}
		return 1
	}
	if quality := cmp.Or(compareHDRAndCodec(a.metadata, b.metadata), comparePack(a.metadata, b.metadata, kind)); quality != 0 {
		return quality
	}
	if a.LastCachedAt != b.LastCachedAt {
		return cmp.Compare(b.LastCachedAt, a.LastCachedAt)
	}
	return cmp.Compare(b.Seeds, a.Seeds)
}

func mergeCandidates(torrents []candidate) []candidate {
	positions := make(map[string]int, len(torrents))
	out := make([]candidate, 0, len(torrents))
	for _, item := range torrents {
		if index, found := positions[item.Hash]; found {
			old := &out[index]
			old.Seeds = min(max(old.Seeds, item.Seeds), 999)
			old.Size = max(old.Size, item.Size)
			if len(item.Name) >= len(old.Name) {
				old.Name, old.metadata = item.Name, item.metadata
			}
			continue
		}
		positions[item.Hash] = len(out)
		out = append(out, item)
	}
	return slices.DeleteFunc(out, func(c candidate) bool { return c.Size < minFileSize })
}
