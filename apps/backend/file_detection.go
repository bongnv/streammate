package main

import (
	"strings"
	"time"
)

type movieKey struct {
	title string
	year  int
}

func cleanMovieTitle(name string) string {
	return normalizeName(strings.NewReplacer(".", " ", "_", " ", "-", " ").Replace(name))
}

func movieTitleKey(m metadata) movieKey {
	title := cleanMovieTitle(m.Title)
	if title == "" || title == "movie" || title == "video" || (len(title) <= 2 && digits.MatchString(title)) {
		return movieKey{}
	}
	var year int
	if m.YearFrom == m.YearTo && m.YearFrom >= 1888 && m.YearFrom <= time.Now().Year()+1 {
		year = m.YearFrom
	}
	return movieKey{title, year}
}

func movieTorrentKey(info torrentNameInfo) movieKey {
	if info.episode.present || info.dashed.present || info.numberAfterYear {
		return movieKey{}
	}
	return movieTitleKey(info.metadata)
}

func movieFileKey(info filePathInfo) movieKey {
	if episodeLike(info) || info.multipleEpisodes {
		return movieKey{}
	}
	return movieTitleKey(info.metadata)
}

func episodeLike(info filePathInfo) bool {
	return info.episode.present || info.dashed.present || info.numberAfterYear
}

type episodeFormat int

const (
	noEpisode episodeFormat = iota
	taggedEpisode
	numberedEpisode
)

func chooseSeason(season seasonNumber, fallback int) int {
	if season.present {
		return season.value
	}
	return fallback
}

func seriesEpisode(info filePathInfo, fallback int) (season, episode int, format episodeFormat) {
	season = chooseSeason(info.season, fallback)
	if info.episode.present {
		return season, info.episode.number, taggedEpisode
	}
	// A track marker is stronger evidence than a dashed number in a title.
	if info.track != nil {
		return season, *info.track, numberedEpisode
	}
	if info.dashed.present {
		// A bare pair such as 6-8 is not enough to override a different season in the path.
		if info.conflictingSeason || (info.season.present && season != ambiguousSeason && season != info.dashed.season.value) {
			return ambiguousSeason, 0, taggedEpisode
		}
		return info.dashed.season.value, info.dashed.number, taggedEpisode
	}
	return 0, 0, noEpisode
}

// Classify the complete inventory so a single movie and a pack are distinguished.
func classifyFiles(files []torrentFile, target media, parent movieKey) {
	parsed := make([]filePathInfo, len(files))
	tagged := false
	var main []int
	ambiguous := false
	for i := range files {
		f := &files[i]
		if f.Size < minFileSize {
			continue
		}
		info := parseTorrentFilePath(f.Path)
		parsed[i] = info
		if info.extra {
			continue
		}
		if info.multipleEpisodes || (target.Kind == series && info.trackRange) {
			ambiguous = true
			continue
		}
		if target.Kind == series {
			s, e, format := seriesEpisode(info, target.Season)
			// Track numbers can coexist with compact or bare numbered files.
			tagged = tagged || format == taggedEpisode
			if s == ambiguousSeason || (info.wordedEpisodePath && info.conflictingSeason) {
				ambiguous = true
			} else if format != noEpisode {
				f.ImdbID, f.Season, f.Episode = target.ImdbID, &s, &e
			}
			continue
		}
		if info.split {
			ambiguous = true
		}
		main = append(main, i)
	}
	if target.Kind == series {
		if !tagged && !ambiguous {
			assignNumberedEpisodes(files, parsed, target)
		}
		for i := range files {
			f, info := &files[i], parsed[i]
			if f.ImdbID == 0 && f.Size >= minFileSize && f.Size <= maxFileSize && isVideoExtension(info.extension) &&
				!info.extra && !info.split && !info.multipleEpisodes && !info.trackRange {
				f.Lookup = lookupReview
			}
		}
		return
	}
	if ambiguous || len(main) == 0 {
		return
	}
	if len(main) == 1 {
		// A lone episode is not a movie pack.
		f := &files[main[0]]
		if info := parsed[main[0]]; !info.episode.present && !info.dashed.present {
			f.ImdbID = target.ImdbID
		}
		return
	}
	groups := map[movieKey][]int{}
	for _, i := range main {
		key := movieFileKey(parsed[i])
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
				files[i].Lookup = lookupReview
			} else if len(groups) > 1 {
				files[i].Lookup = lookupPending
			}
		}
	}
}

// For an untagged season, prefer compact numbers (102 or 0102) over bare track numbers.
// Never infer from resolution, a release year, or the episode being requested.
func assignNumberedEpisodes(files []torrentFile, parsed []filePathInfo, target media) {
	for _, compact := range []bool{true, false} {
		found := false
		for i := range files {
			f, info := &files[i], parsed[i]
			if f.Season != nil || f.Size < minFileSize || info.extra {
				continue
			}
			var s, e int
			if compact {
				if !info.compact.present {
					continue
				}
				s, e = info.compact.season.value, info.compact.number
				n := s*100 + e
				if n >= 1888 && n <= 2100 || n == 1080 || n == 2160 || n == 720 || n == 480 {
					continue
				}
			} else {
				s = chooseSeason(info.season, target.Season)
				if s == ambiguousSeason || info.trailingNumber == nil {
					continue
				}
				e = *info.trailingNumber
			}
			f.ImdbID, f.Season, f.Episode = target.ImdbID, &s, &e
			found = true
		}
		if found {
			return
		}
	}
}
