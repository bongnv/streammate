package main

import (
	"path"
	"regexp"
	"strings"
	"time"
)

var (
	fullEpisodeTags = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:\b|_)S(\d{1,2})[ ._-]*E(\d{1,3})(?:\b|_)`),
		regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{1,3})\b`),
		regexp.MustCompile(`(?i)\bSeason[ ._-]+(\d{1,2})[ ./_-]+Episode[ ._-]+(\d{1,3})\b`),
	}
	dashedEpisode  = regexp.MustCompile(`\b(\d{1,2})-(\d{1,3})\b`)
	trackPrefix    = regexp.MustCompile(`^(\d{1,2})(?:[._ ]|$)`)
	trackInTitle   = regexp.MustCompile(`\s+-\s+(\d{1,2})\s+-\s+`)
	trackRange     = regexp.MustCompile(`(?i)^\d{1,2}\s*(?:&|\+|,|to|and|\s+-)\s*\d{1,2}\b`)
	seasonRange    = regexp.MustCompile(`(?i)\b(?:s|seasons?[ ._-]+)\d{1,2}\s*(?:-|to)\s*s?\d{1,2}\b`)
	episodeTag     = regexp.MustCompile(`(?i)(?:\b|_)E(\d{1,3})(?:\b|_)`)
	seasonTag      = regexp.MustCompile(`(?i)(?:\b|_)(?:S|Season[ ._-]+)(\d{1,2})(?:\b|_|E\d)`)
	videoExtension = regexp.MustCompile(`(?i)\.(?:mkv|mk3d|mp4|m4v|mov|avi)$`)

	compactEpisode   = regexp.MustCompile(`(?:^|[ ._-])(\d{1,2})(\d{2})(?:[ ._-]|$)`)
	looseEpisode     = regexp.MustCompile(`(?:^|[ ._-])(\d{1,2})\.[a-zA-Z0-9]+$`)
	combinedEpisodes = regexp.MustCompile(`(?i)(?:s\d{1,2}[ ._-]*e|\d{1,2}x|\bepisode[ ._-]*|\be)\d{1,3}(?:[ .,_+&-]*(?:s\d{1,2})?(?:e(?:pisode)?|x)[ ._-]*\d{1,3}|[ ._]*(?:-|,|&|\+|to|and)[ ._]*(?:(?:s?\d{1,2}[xe]|e(?:pisode)?)[ ._-]*)?\d{1,3}\b)`)
	extraVideo       = regexp.MustCompile(`(?i)(?:^|[/ ._-])(?:samples?|trailers?|extras?|featurettes?|bonus|deleted[ ._-]scenes)(?:$|[/ ._-])`)
	splitDisc        = regexp.MustCompile(`(?i)\b(?:cd|disc|disk)[ ._-]*\d+\b`)
	releaseYear      = regexp.MustCompile(`\b(?:18|19|20)\d{2}\b`)
	numberedTrack    = regexp.MustCompile(`^[ ._-]*\d{1,3}(?:[ ._-]|$)`)
	episodeMarker    = regexp.MustCompile(`(?i)(?:\b|_)(?:s\d{1,2}[ ._-]*e|\d{1,2}x|e(?:pisode[ ._-]*)?)\d{1,3}(?:\b|_)`)
)

type movieKey struct {
	title string
	year  int
}

func cleanMovieTitle(name string) string {
	return normalizeName(strings.NewReplacer(".", " ", "_", " ", "-", " ").Replace(name))
}

func validMovieYear(text string) int {
	y := integer(text)
	if y < 1888 || y > time.Now().Year()+1 {
		return 0
	}
	return y
}

func movieFromPath(name string) movieKey {
	key, _ := movieCandidate(name)
	return key
}

// Episode markers and numbered tracks after a year are unsafe movie queries.
// Give them the same empty key as untitled files so only those files fall back.
func movieCandidate(name string) (key movieKey, episodeLike bool) {
	if _, _, format := episodeNumbers(name, media{Kind: movie}); format != noEpisode {
		return movieKey{}, true
	}
	base := videoExtension.ReplaceAllString(strings.ReplaceAll(path.Base(name), "_", " "), "")
	years := releaseYear.FindAllStringIndex(base, -1)
	// A leading number can be the title, as in 1917 or 2001 A Space Odyssey.
	numericTitle := len(years) > 0 && years[0][0] == 0
	if numericTitle {
		years = years[1:]
	}
	var year int
	if len(years) > 0 {
		pos := years[0]
		if numberedTrack.MatchString(base[pos[1]:]) {
			return movieKey{}, true
		}
		if len(years) == 1 {
			year = validMovieYear(base[pos[0]:pos[1]])
		}
		base = base[:pos[0]]
	} else {
		folder := strings.ReplaceAll(path.Base(path.Dir(name)), "_", " ")
		if hints := releaseYear.FindAllString(folder, 2); len(hints) == 1 {
			year = validMovieYear(hints[0])
		}
		// Strip the extension and release metadata, not a numeric movie title.
		if numericTitle {
			base = base[:4] + " " + parseMetadata(base[4:]).Title
		} else {
			base = parseMetadata(base).Title
		}
	}
	title := cleanMovieTitle(base)
	if title == "" || title == "movie" || title == "video" || (len(title) <= 2 && digits.MatchString(title)) {
		return movieKey{}, false
	}
	return movieKey{title, year}, false
}

func multipleEpisodes(name string) bool {
	base := path.Base(name)
	return combinedEpisodes.MatchString(base) || len(episodeMarker.FindAllStringIndex(base, 2)) > 1
}

// A range is not a usable default, but a more specific folder or explicit
// episode tag can still identify the season. Season zero is valid for specials.
const ambiguousSeason = -1

func seasonHint(name string, fallback int) int {
	for part := name; part != "." && part != "/"; part = path.Dir(part) {
		label := path.Base(part)
		if seasonRange.MatchString(label) {
			return ambiguousSeason
		}
		tags := seasonTag.FindAllStringSubmatch(label, -1)
		if len(tags) == 0 {
			continue
		}
		season := integer(tags[0][1])
		for _, tag := range tags[1:] {
			if integer(tag[1]) != season {
				return ambiguousSeason
			}
		}
		return season
	}
	return fallback
}

type episodeFormat int

const (
	noEpisode episodeFormat = iota
	taggedEpisode
	numberedEpisode
)

func episodeNumbers(name string, target media) (season, episode int, format episodeFormat) {
	base := path.Base(name)
	for _, pattern := range fullEpisodeTags {
		if match := pattern.FindStringSubmatch(base); match != nil {
			return integer(match[1]), integer(match[2]), taggedEpisode
		}
	}
	if match := episodeTag.FindStringSubmatch(base); match != nil {
		return seasonHint(name, target.Season), integer(match[1]), taggedEpisode
	}
	// A leading track wins over numeric text in a title ("1. 1-23-45").
	// Don't treat numbered movies as episodes.
	if target.Kind == series {
		for _, pattern := range []*regexp.Regexp{trackPrefix, trackInTitle} {
			if match := pattern.FindStringSubmatch(base); match != nil {
				return seasonHint(name, target.Season), integer(match[1]), numberedEpisode
			}
		}
	}
	if match := dashedEpisode.FindStringSubmatch(base); match != nil {
		return integer(match[1]), integer(match[2]), taggedEpisode
	}
	return 0, 0, noEpisode
}

// Classify the complete inventory so a single movie and a pack are distinguished.
func classifyFiles(files []torrentFile, target media, parent movieKey) {
	tagged := false
	var main []int
	ambiguous := false
	for i := range files {
		f := &files[i]
		if f.Size < minFileSize || extraVideo.MatchString(f.Path) {
			continue
		}
		if multipleEpisodes(f.Path) || (target.Kind == series && trackRange.MatchString(path.Base(f.Path))) {
			ambiguous = true
			continue
		}
		if target.Kind == series {
			s, e, format := episodeNumbers(f.Path, target)
			// Track numbers can coexist with compact or bare numbered files.
			tagged = tagged || format == taggedEpisode
			if s == ambiguousSeason {
				ambiguous = true
			} else if format != noEpisode {
				f.ImdbID, f.Season, f.Episode = target.ImdbID, &s, &e
			}
			continue
		}
		if splitDisc.MatchString(f.Path) {
			ambiguous = true
		}
		main = append(main, i)
	}
	if target.Kind == series && !tagged && !ambiguous {
		assignNumberedEpisodes(files, target)
		return
	}
	if ambiguous || len(main) == 0 {
		return
	}
	if len(main) == 1 {
		// A lone episode is not a movie pack.
		f := &files[main[0]]
		if _, _, format := episodeNumbers(f.Path, target); format == noEpisode {
			f.ImdbID = target.ImdbID
		}
		return
	}
	groups := map[movieKey][]int{}
	for _, i := range main {
		key := movieFromPath(files[i].Path)
		groups[key] = append(groups[key], i)
	}
	// Identical editions of the known parent do not need a lookup.
	if parent.title != "" && len(groups[parent]) == len(main) {
		for _, i := range main {
			files[i].ImdbID = target.ImdbID
		}
		return
	}
	for key, group := range groups {
		for _, i := range group {
			if key.title == "" {
				files[i].ImdbID, files[i].Lookup = target.ImdbID, lookupFallback
			} else if len(groups) > 1 {
				files[i].Lookup = lookupPending
			}
		}
	}
}

// For an untagged season, prefer compact numbers (102 or 0102) over bare track numbers.
// Never infer from resolution, a release year, or the episode being requested.
func assignNumberedEpisodes(files []torrentFile, target media) {
	for _, pattern := range []*regexp.Regexp{compactEpisode, looseEpisode} {
		found := false
		for i := range files {
			f := &files[i]
			if f.Season != nil || f.Size < minFileSize || extraVideo.MatchString(f.Path) {
				continue
			}
			match := pattern.FindStringSubmatch(path.Base(f.Path))
			if match == nil {
				continue
			}
			s, e := target.Season, integer(match[len(match)-1])
			if pattern == compactEpisode {
				if n := integer(match[1] + match[2]); n >= 1888 && n <= 2100 || n == 1080 || n == 2160 || n == 720 || n == 480 {
					continue
				}
				s = integer(match[1])
			} else {
				s = seasonHint(f.Path, s)
				if s == ambiguousSeason {
					continue
				}
			}
			f.ImdbID = target.ImdbID
			f.Season = &s
			f.Episode = &e
			found = true
		}
		if found {
			return
		}
	}
}
