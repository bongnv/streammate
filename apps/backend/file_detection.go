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
		regexp.MustCompile(`(?i)\b(\d{1,2})[-x](\d{1,3})\b`),
		regexp.MustCompile(`(?i)\bSeason[ ._-]+(\d{1,2})[ ./_-]+Episode[ ._-]+(\d{1,3})\b`),
	}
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

func movieFromPath(name string) movieKey {
	base := strings.ReplaceAll(path.Base(name), "_", " ")
	years := releaseYear.FindAllStringIndex(base, -1)
	// A numeric title such as 1917 or 2001 A Space Odyssey is not a release year.
	if len(years) > 1 && years[0][0] == 0 {
		years = years[1:]
	}
	if len(years) != 1 {
		return movieKey{}
	}
	year := years[0]
	title := cleanMovieTitle(base[:year[0]])
	y := integer(base[year[0]:year[1]])
	if title == "" || y < 1888 || y > time.Now().Year()+1 || numberedTrack.MatchString(base[year[1]:]) {
		return movieKey{}
	}
	return movieKey{title, y}
}

func multipleEpisodes(name string) bool {
	base := path.Base(name)
	return combinedEpisodes.MatchString(base) || len(episodeMarker.FindAllStringIndex(base, 2)) > 1
}

// A pack directory can describe a range. Only the filename identifies an
// episode; the nearest season label can supply a missing season.
func fileSeason(name string, fallback int) int {
	for part := name; part != "." && part != "/"; part = path.Dir(part) {
		if match := seasonTag.FindStringSubmatch(path.Base(part)); match != nil {
			return integer(match[1])
		}
	}
	return fallback
}

func episodeNumbers(name string) (season, episode int, found bool) {
	base := path.Base(name)
	for _, pattern := range fullEpisodeTags {
		if match := pattern.FindStringSubmatch(base); match != nil {
			return integer(match[1]), integer(match[2]), true
		}
	}
	if match := episodeTag.FindStringSubmatch(base); match != nil {
		return fileSeason(name, 1), integer(match[1]), true
	}
	return 0, 0, false
}

// classifyFiles runs only for a new inventory. Keep unassigned videos visible to admins.
func classifyFiles(files []torrentFile, target media, parent movieKey) {
	tagged := false
	var main []int
	ambiguous := false
	for i := range files {
		f := &files[i]
		if f.Size < minFileSize || extraVideo.MatchString(f.Path) {
			continue
		}
		if multipleEpisodes(f.Path) {
			ambiguous = true
			continue
		}
		s, e, tag := episodeNumbers(f.Path)
		if target.Kind == series {
			if tag {
				tagged = true
				f.ImdbID = target.ImdbID
				f.Season = &s
				f.Episode = &e
			}
			continue
		}
		if tag || splitDisc.MatchString(f.Path) {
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
		files[main[0]].ImdbID = target.ImdbID
		return
	}
	const maxLookupsPerHash = 20
	groups := map[movieKey][]int{}
	for _, i := range main {
		key := movieFromPath(files[i].Path)
		if key.year != 0 && (groups[key] != nil || len(groups) < maxLookupsPerHash) {
			groups[key] = append(groups[key], i)
		}
	}
	if len(groups) == 1 && len(groups[parent]) == len(main) {
		for _, i := range main {
			files[i].ImdbID = target.ImdbID
		}
	}
	if len(groups) < 2 {
		return
	}
	for _, group := range groups {
		for _, i := range group {
			files[i].Pending = true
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
			if f.Size < minFileSize || extraVideo.MatchString(f.Path) {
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
				s = fileSeason(f.Path, s)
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
