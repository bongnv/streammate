package main

import (
	"cmp"
	"context"
	"fmt"
	"net/url"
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
	Is3D, IsRemux                    bool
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

var (
	digits      = regexp.MustCompile(`^\d+$`)
	imdbPattern = regexp.MustCompile(`^tt\d+$`)
	hashPattern = regexp.MustCompile(`^[a-f0-9]{40}$`)
)

func resolveMedia(ctx context.Context, client *upstream, apiKey, kind, id string) (media, error) {
	result := media{Kind: kind}
	invalid := problem(400, "invalid mediaId")
	parts := strings.Split(id, ":")
	identifier := parts[0]
	tmdb := strings.HasPrefix(strings.ToLower(identifier), "tmdb")
	if tmdb {
		if len(identifier) > 4 {
			parts[0] = identifier[4:]
		} else {
			parts = parts[1:]
			if len(parts) == 0 {
				return result, invalid
			}
			switch strings.ToLower(parts[0]) {
			case "movie":
				if kind != movie {
					return result, invalid
				}
				parts = parts[1:]
			case "series", "tv":
				if kind != series {
					return result, invalid
				}
				parts = parts[1:]
			}
		}
	}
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
	if tmdb {
		id, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil || id <= 0 || !digits.MatchString(parts[0]) {
			return result, invalid
		}
		tmdbKind := kind
		if kind == series {
			tmdbKind = "tv"
		}
		endpoint := fmt.Sprintf("https://api.themoviedb.org/3/%s/%d/external_ids", tmdbKind, id)
		var response struct {
			ImdbCode string `json:"imdb_id"`
		}
		if err := client.getJSON(ctx, endpoint, url.Values{"api_key": {apiKey}}, &response); err != nil {
			return result, err
		}
		if response.ImdbCode == "" {
			return result, problem(404, fmt.Sprintf("No IMDb ID found for TMDB ID %d", id))
		}
		result.ImdbCode = response.ImdbCode
	}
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

type metadataRule struct {
	pattern *regexp.Regexp
	apply   func(*metadata, []string)
}

func rule(pattern string, apply func(*metadata, []string)) metadataRule {
	return metadataRule{regexp.MustCompile(pattern), apply}
}

var metadataRules = []metadataRule{
	rule(`\(?\b((?:19[4-9]|20[0-5])[0-9])\b`, func(m *metadata, a []string) { m.YearFrom, m.YearTo = integer(a[1]), integer(a[1]) }),
	rule(`\(?\b((?:19[4-9]|20[0-5])[0-9])\s*(?:[- ]|to)\s*((?:19[4-9]|20[0-5])[0-9])\b`, func(m *metadata, a []string) { m.YearFrom, m.YearTo = integer(a[1]), integer(a[2]) }),
	rule(`(?i)(?:\b|_)(?:HD-?)?T(?:ELE)?S(?:YNC)?(?:\b|_)|\bTS-?Rip\b`, func(m *metadata, _ []string) { m.Source = sourceTS }),
	rule(`(?i)\b(?:HD-?)?CAM(?:rip)?\b|\bPreDVDRip\b`, func(m *metadata, _ []string) { m.Source = sourceCam }),
	rule(`(?i)\bDVDRip\b|\bDVD(?:R[0-9])?\b`, func(m *metadata, _ []string) { m.Source = sourceDVD }),
	rule(`(?i)\bDVDScr\b`, func(m *metadata, _ []string) { m.Source = sourceScr }),
	rule(`\bHDTV\b`, func(m *metadata, _ []string) { m.Source = sourceHDTV }),
	rule(`(?i:\bBlu-?ray\b|\b(?:BR|BD)Rip\b)|\bBD\b`, func(m *metadata, _ []string) { m.Source = sourceBluray }),
	rule(`(?i)\b(?:BD|BR)REMUX\b|\bBlu-?ray(?:[\s.]|.+\b)Remux\b`, func(m *metadata, _ []string) { m.Source, m.IsRemux = sourceBluray, true }),
	rule(`(?i)\bWEB-?Rip?\b`, func(m *metadata, _ []string) { m.Source = sourceWeb }),
	rule(`(?i)\bWEB-?(?:Mux|DL)?\b|\b(?:DL|Web)Mux\b`, func(m *metadata, _ []string) { m.Source, m.IsRemux = sourceWeb, true }),
	rule(`(?i)\b4k\b`, func(m *metadata, _ []string) { m.Resolution = 2160 }),
	rule(`(?i)\b([0-9]{3,4})[pi]\b`, func(m *metadata, a []string) { m.Resolution = integer(a[1]) }),
	rule(`(?i)\b3d\b`, func(m *metadata, _ []string) { m.Is3D = true }),
	rule(`(?i)\bxvid\b`, func(m *metadata, _ []string) { m.Codec = 1 }),
	rule(`(?i)\b[xh][\s.]?264\b`, func(m *metadata, _ []string) { m.Codec = 2 }),
	rule(`(?i)\b(?:[xh][\s.]?265|hevc)\b`, func(m *metadata, _ []string) { m.Codec = 3 }),
	rule(`(?i)\bHDR(?:10|10\+|10Plus)?\b`, func(m *metadata, _ []string) { m.Color = 1 }),
	rule(`(?i)\b(?:DV|DoVi)\b|\bDolby[\s._-]Vision\b`, func(m *metadata, _ []string) { m.Color = 2 }),
	rule(`(?i)\b(?:season|Temporada|Saison)[.\s-]*(\d{1,2})\b`, func(m *metadata, a []string) { m.SeasonFrom, m.SeasonTo = integer(a[1]), integer(a[1]) }),
	rule(`(?i)(?:\b|_|\[|\()s(\d{1,2})(?:\b|_|\]|\))`, func(m *metadata, a []string) { m.SeasonFrom, m.SeasonTo = integer(a[1]), integer(a[1]) }),
	rule(`(?i)\b(?:season|Temporada|Seasons)[.\s-]+(\d{1,2})\s*(?:to|-|\s)\s*(\d{1,2})\b`, func(m *metadata, a []string) { m.SeasonFrom, m.SeasonTo = integer(a[1]), integer(a[2]) }),
	rule(`(?i)(?:\b|\[)S(\d{2})\s*(?:to|-)?\s*S?(\d{2})(?:\b|\])`, func(m *metadata, a []string) { m.SeasonFrom, m.SeasonTo = integer(a[1]), integer(a[2]) }),
	rule(`(?i)\bS(\d{2})-?E(\d{2})\b`, func(m *metadata, a []string) {
		m.SeasonFrom, m.SeasonTo = integer(a[1]), integer(a[1])
		m.EpisodeFrom, m.EpisodeTo = integer(a[2]), integer(a[2])
	}),
	rule(`(?i)\bE(\d{2})[-,]E?(\d{2})\b`, func(m *metadata, a []string) { m.EpisodeFrom, m.EpisodeTo = integer(a[1]), integer(a[2]) }),
}

var titleBrackets = regexp.MustCompile(`[[(].*[\])]`)

func parseMetadata(name string) metadata {
	name = strings.NewReplacer("р", "p", "–", "-").Replace(name)
	m := metadata{}
	offset := len(name)
	for _, r := range metadataRules {
		match := r.pattern.FindStringSubmatchIndex(name)
		if match == nil {
			continue
		}
		offset = min(offset, match[0])
		values := make([]string, len(match)/2)
		for i := range values {
			if match[2*i] >= 0 {
				values[i] = name[match[2*i]:match[2*i+1]]
			}
		}
		r.apply(&m, values)
	}
	m.Title = strings.Trim(strings.TrimSpace(titleBrackets.ReplaceAllString(name[:offset], "")), "-. ")
	return m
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
		seen[item.Hash] = true
		if item.Seeds >= 1 && item.Size >= minFileSize && item.Size <= maxTorrentSize &&
			(target.Kind != movie || item.Size <= maxFileSize) && metadataMatches(item.metadata, target) {
			out = append(out, item)
		}
	}
	return out
}

func compareQuality(a, b metadata, kind string) int {
	order := []int{
		cmp.Compare(b.Resolution, a.Resolution),
		cmp.Compare(hdr(b.Color), hdr(a.Color)),
		cmp.Compare(b.Codec, a.Codec),
	}
	if kind == series {
		order = append(order,
			cmp.Compare(unknown(b.SeasonFrom), unknown(a.SeasonFrom)),
			cmp.Compare(b.SeasonTo-b.SeasonFrom, a.SeasonTo-a.SeasonFrom),
			cmp.Compare(unknown(b.EpisodeFrom), unknown(a.EpisodeFrom)),
			cmp.Compare(b.EpisodeTo-b.EpisodeFrom, a.EpisodeTo-a.EpisodeFrom))
	}
	for _, result := range order {
		if result != 0 {
			return result
		}
	}
	return 0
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

func compareCandidate(a, b candidate, kind string) int {
	if a.LastCachedAt != b.LastCachedAt {
		return cmp.Compare(b.LastCachedAt, a.LastCachedAt)
	}
	if quality := compareQuality(a.metadata, b.metadata, kind); quality != 0 {
		return quality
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
