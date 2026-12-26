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
	LastCachedAt, LastCheckedAt int64
}

// knownMiss reports whether the last TorBox cache check found no cached copy.
func (c candidate) knownMiss() bool {
	return c.LastCheckedAt > c.LastCachedAt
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

// channels matches an optional channel count after an audio codec, written
// as "5.1", "5 1" or "51" depending on how the name was cleaned.
const channels = `(?:\d[\s.]?\d)?`

// audioRules run after metadataRules and do not end the title, so a title
// word such as "Opus" stays in the title.
var audioRules = []metadataRule{
	rule(`(?i)\bAAC`+channels+`\b`, func(m *metadata, _ []string) { m.Audio = audioAAC }),
	rule(`(?i)\bOpus`+channels+`\b`, func(m *metadata, _ []string) { m.Audio = audioOpus }),
	rule(`(?i)\b(?:DD|AC-?3)`+channels+`\b`, func(m *metadata, _ []string) { m.Audio = audioDD }),
	rule(`(?i)\b(?:DDPA?`+channels+`\b|DD\+|E-?AC-?3\b)`, func(m *metadata, _ []string) { m.Audio = audioDDPlus }),
	rule(`(?i)\bDTS`+channels+`\b`, func(m *metadata, _ []string) { m.Audio = audioDTS }),
	rule(`(?i)\bFLAC`+channels+`\b`, func(m *metadata, _ []string) { m.Audio = audioFLAC }),
	rule(`(?i)\bDTS[\s.-]?HD(?:[\s.-]?MA)?\b`, func(m *metadata, _ []string) { m.Audio = audioDTSHD }),
	rule(`(?i)\bTrue-?HD`+channels+`\b`, func(m *metadata, _ []string) { m.Audio = audioTrueHD }),
	rule(`(?i)\bDTS[\s.:-]?X\b`, func(m *metadata, _ []string) { m.Audio = audioDTSX }),
	rule(`(?i)\bAtmos\b|\bDDPA`+channels+`\b`, func(m *metadata, _ []string) { m.Atmos = true }),
}

var (
	// sitePrefix matches a site name before the title, as in
	// "www.UIndex.org - Title" or "[ www.Site.com ] - Title".
	sitePrefix    = regexp.MustCompile(`(?i)^\s*(?:www\.\S+|\[\s*www\.[^\]]+\])\s+-\s+`)
	titleBrackets = regexp.MustCompile(`[[(].*[\])]`)
	videoFile     = regexp.MustCompile(`(?i)\.(?:mkv|mk3d|mp4|m4v|mov|avi)$`)
	siteTag       = regexp.MustCompile(`\s*\[[^\[\]]*\]$`)
	bracketGroup  = regexp.MustCompile(`([A-Za-z0-9+]*)-\[([^\[\]]+)\]$`)
	dashGroup     = regexp.MustCompile(`([A-Za-z0-9+]*)-([A-Za-z0-9]+)$`)
)

func parseMetadata(name string) metadata {
	name = strings.NewReplacer("р", "p", "–", "-").Replace(name)
	name = sitePrefix.ReplaceAllString(name, "")
	m := metadata{}
	offset := len(name)
	for _, r := range metadataRules {
		if start, ok := r.applyTo(&m, name); ok {
			offset = min(offset, start)
		}
	}
	for _, r := range audioRules {
		r.applyTo(&m, name)
	}
	m.Title = strings.Trim(strings.TrimSpace(titleBrackets.ReplaceAllString(name[:offset], "")), "-. ")
	m.Group = releaseGroup(name, offset)
	return m
}

// applyTo applies the rule's first match in name and reports where it starts.
func (r metadataRule) applyTo(m *metadata, name string) (int, bool) {
	match := r.pattern.FindStringSubmatchIndex(name)
	if match == nil {
		return 0, false
	}
	values := make([]string, len(match)/2)
	for i := range values {
		if match[2*i] >= 0 {
			values[i] = name[match[2*i]:match[2*i+1]]
		}
	}
	r.apply(m, values)
	return match[0], true
}

// releaseGroup returns the group a name ends with, as in "...x264-FLUX" or
// "...AAC5.1-[YTS.MX]". A trailing site tag such as "[eztv]" is ignored. The
// group must come after the release details that start at offset, so a title
// like "Ant-Man" is not a group. Format words such as "WEB-DL" or "DTS-HD"
// that a metadata rule matches are not groups either.
func releaseGroup(name string, offset int) string {
	name = strings.TrimSpace(videoFile.ReplaceAllString(name, ""))
	match := bracketGroup.FindStringSubmatchIndex(name)
	if match == nil {
		name = strings.TrimSpace(siteTag.ReplaceAllString(name, ""))
		match = dashGroup.FindStringSubmatchIndex(name)
	}
	if match == nil || match[3] < offset {
		return ""
	}
	previous, group := name[match[2]:match[3]], name[match[4]:match[5]]
	if digits.MatchString(group) || strings.EqualFold(group, "mux") {
		return ""
	}
	pair := previous + "-" + group
	for _, r := range slices.Concat(metadataRules, audioRules) {
		for _, found := range r.pattern.FindAllStringIndex(pair, -1) {
			if found[1] > len(previous)+1 {
				return ""
			}
		}
	}
	return group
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

// compareFormat puts the highest resolution first, then HDR, then the best
// codec.
func compareFormat(a, b metadata) int {
	return cmp.Or(
		cmp.Compare(b.Resolution, a.Resolution),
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

// compareCandidate orders candidates for cache checks. Known misses go last.
// Then come the highest resolution, torrents seen cached before never checked
// ones, the best quality, the most recently cached and the most seeds.
func compareCandidate(a, b candidate, kind string) int {
	if a.knownMiss() != b.knownMiss() {
		if a.knownMiss() {
			return 1
		}
		return -1
	}
	if a.Resolution != b.Resolution {
		return cmp.Compare(b.Resolution, a.Resolution)
	}
	if seenA, seenB := a.LastCachedAt > 0, b.LastCachedAt > 0; seenA != seenB {
		if seenA {
			return -1
		}
		return 1
	}
	if quality := cmp.Or(compareFormat(a.metadata, b.metadata), comparePack(a.metadata, b.metadata, kind)); quality != 0 {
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
