package main

import (
	"regexp"
	"slices"
	"strings"
)

type metadataRule struct {
	pattern *regexp.Regexp
	apply   func(*metadata, []string)
}

func rule(pattern string, apply func(*metadata, []string)) metadataRule {
	return metadataRule{regexp.MustCompile(pattern), apply}
}

var metadataRules = []metadataRule{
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
	rule(`(?i)(?:\bS\d{1,2}[ ._-]*|\b|_)E(\d{1,3})[ ._]*[-,][ ._]*E?(\d{1,3})(?:\b|_)`, func(m *metadata, a []string) { m.EpisodeFrom, m.EpisodeTo = integer(a[1]), integer(a[2]) }),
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
	titleBrackets = regexp.MustCompile(`\[[^\[\]]*\]|\([^()]*\)`)
	trailingTag   = regexp.MustCompile(`(?:` + titleBrackets.String() + `)$`)
	bracketGroup  = regexp.MustCompile(`([A-Za-z0-9+]*)-\[([^\[\]]+)\]$`)
	dashGroup     = regexp.MustCompile(`([A-Za-z0-9+]*)-([A-Za-z0-9]+)$`)
)

type torrentNameInfo struct {
	metadata
	season          seasonNumber
	episode, dashed episodeNumber
	numberAfterYear bool
}

func parseTorrentName(name string) torrentNameInfo {
	return scanReleaseName(name).torrentNameInfo
}

type releaseFacts struct {
	torrentNameInfo
	yearToken bool
}

const yearDigits = `(?:18[89]\d|19\d{2}|20\d{2})`

var (
	explicitYear      = regexp.MustCompile(`\(\s*(` + yearDigits + `)\s*\)|\[\s*(` + yearDigits + `)\s*\]`)
	bareYear          = regexp.MustCompile(`\b` + yearDigits + `\b`)
	yearRange         = regexp.MustCompile(`^(` + yearDigits + `)\s*(?:[- ]|to)\s*(` + yearDigits + `)\b`)
	releaseSeparators = strings.NewReplacer("р", "p", "–", "-", "_", " ")
)

func scanReleaseName(name string) releaseFacts {
	name = sitePrefix.ReplaceAllString(releaseSeparators.Replace(name), "")
	name = strings.TrimSpace(trimVideoExtension(name))
	var facts releaseFacts
	name, directYear, explicit := removeExplicitYears(name)
	m := &facts.metadata
	offset := len(name)
	if explicit {
		facts.yearToken = true
		m.YearFrom, m.YearTo = directYear, directYear
	} else {
		years := bareYear.FindAllStringIndex(name, -1)
		// A leading bare number can be a title: 1917 or 2001 A Space Odyssey.
		if len(years) > 0 && years[0][0] == 0 {
			years = years[1:]
		}
		if len(years) > 0 {
			facts.yearToken = true
			offset = years[0][0]
			facts.numberAfterYear = numberedTrack.MatchString(name[years[0][1]:])
			if len(years) == 1 {
				m.YearFrom = integer(name[years[0][0]:years[0][1]])
				m.YearTo = m.YearFrom
			} else if match := yearRange.FindStringSubmatch(name[offset:]); match != nil {
				m.YearFrom, m.YearTo = integer(match[1]), integer(match[2])
			}
		}
	}
	episodeName := maskEpisodeDates(name)
	var episodeOffset int
	facts.episode, episodeOffset = readEpisodeTag(episodeName)
	facts.dashed = readDashedEpisode(episodeName)
	if episodeOffset >= 0 {
		offset = min(offset, episodeOffset)
		m.EpisodeFrom, m.EpisodeTo = facts.episode.number, facts.episode.number
	}
	for _, r := range metadataRules {
		if start, ok := r.applyTo(m, episodeName); ok {
			offset = min(offset, start)
		}
	}
	for _, r := range audioRules {
		r.applyTo(m, name)
	}
	facts.season = readSeasonTag(episodeName)
	if facts.episode.season.present {
		m.SeasonFrom, m.SeasonTo = facts.episode.season.value, facts.episode.season.value
		if !facts.season.present {
			facts.season = facts.episode.season
		}
	}
	title := name[:offset]
	if offset < len(name) {
		// The first release tag may be inside brackets that start before it.
		title = strings.TrimRight(title, "([ \t")
	}
	m.Title = strings.Trim(strings.TrimSpace(titleBrackets.ReplaceAllString(title, "")), "-. ")
	m.Group = releaseGroup(name, offset)
	return facts
}

// A bracketed year is a tag, not a title boundary. Keep title words on either side.
// A second, conflicting tag leaves the year unspecified.
func removeExplicitYears(name string) (string, int, bool) {
	tags := explicitYear.FindAllStringSubmatchIndex(name, -1)
	if len(tags) == 0 {
		return name, 0, false
	}
	var parts []string
	var year, end int
	for i, tag := range tags {
		from, to := tag[2], tag[3]
		if from < 0 {
			from, to = tag[4], tag[5]
		}
		value := integer(name[from:to])
		if i == 0 {
			year = value
		} else if value != year {
			year = 0
		}
		if part := strings.Trim(name[end:tag[0]], " ."); part != "" {
			parts = append(parts, part)
		}
		end = tag[1]
	}
	if tail := strings.TrimLeft(name[end:], " ."); tail != "" {
		parts = append(parts, tail)
	}
	return strings.Join(parts, " "), year, true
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

var knownReleaseGroups = [...]string{"AnimeRG", "pseudo", "WeSLeY"}

func releaseGroup(name string, offset int) string {
	// Explicit credits win, including when a site or another tag follows them.
	for suffix := name; len(suffix) > offset; {
		if group := explicitReleaseGroup(suffix, offset); group != "" {
			return group
		}
		tag := trailingTag.FindStringIndex(suffix)
		if tag == nil {
			break
		}
		suffix = strings.TrimSpace(suffix[:tag[0]])
	}
	// A delimited tag can be anything. Only known names count as implicit credits.
	for _, tag := range slices.Backward(titleBrackets.FindAllString(name, -1)) {
		credit := strings.TrimSpace(tag[1 : len(tag)-1])
		for _, group := range knownReleaseGroups {
			if strings.EqualFold(credit, group) && !isFormatTag(credit) {
				return group
			}
		}
	}
	return ""
}

func isFormatTag(tag string) bool {
	for _, r := range slices.Concat(metadataRules, audioRules) {
		if match := r.pattern.FindStringIndex(tag); match != nil && match[0] == 0 && match[1] == len(tag) {
			return true
		}
	}
	return false
}

// Only accept an explicit credit after the release details, so a title like
// Ant-Man is not split. Also reject formats such as WEB-DL and DTS-HD.
func explicitReleaseGroup(name string, offset int) string {
	match := bracketGroup.FindStringSubmatchIndex(name)
	if match == nil {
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
