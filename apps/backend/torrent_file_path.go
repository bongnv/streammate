package main

import (
	"path"
	"regexp"
	"strings"
)

var (
	fullEpisodeTags = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:\b|_)S(\d{1,2})[ ._-]*E(\d{1,3})(?:\b|_)`),
		regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{1,3})\b`),
		regexp.MustCompile(`(?i)\bSeason[ ._-]+(\d{1,2})[ ./_-]+Episode[ ._-]+(\d{1,3})\b`),
	}
	dashedEpisode = regexp.MustCompile(`\b(\d{1,2})-(\d{1,3})\b`)
	episodeDate   = regexp.MustCompile(`\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}-\d{1,2}-(?:\d{4}|\d{1,2}))\b`)
	trackPrefix   = regexp.MustCompile(`^(\d{1,2})(?:(\.[ \t]+)|[._ ]|$)`)
	trackInTitle  = regexp.MustCompile(`\s+-\s+(\d{1,2})\s+-\s+`)
	trackRange    = regexp.MustCompile(`(?i)^\d{1,2}\s*(?:&|\+|,|to|and|\s+-)\s*\d{1,2}\b`)
	seasonRange   = regexp.MustCompile(`(?i)\b(?:s|seasons?[ ._-]+)\d{1,2}\s*(?:-|to)\s*s?\d{1,2}\b`)
	episodeTag    = regexp.MustCompile(`(?i)(?:\b|_)E(\d{1,3})(?:\b|_)`)
	seasonTag     = regexp.MustCompile(`(?i)(?:\b|_)(?:S|Season[ ._-]+)(\d{1,2})(?:\b|_|E\d)`)

	seriesFolder    = regexp.MustCompile(`(?i)^Series[ ._-]+(\d{1,2})(?:[ ._]*(?:-|to)[ ._]*(\d{1,2}))?$`)
	episodeFileName = regexp.MustCompile(`(?i)^Episode[ ._-]+(\d{1,3})(?:\b|_)`)

	compactEpisode   = regexp.MustCompile(`(?:^|[ ._-])(\d{1,2})(\d{2})(?:[ ._-]|$)`)
	looseEpisode     = regexp.MustCompile(`(?:^|[ ._-])(\d{1,2})\.[a-zA-Z0-9]+$`)
	combinedEpisodes = regexp.MustCompile(`(?i)(?:s\d{1,2}[ ._-]*e|\d{1,2}x|\bepisode[ ._-]*|\be)\d{1,3}(?:[ .,_+&-]*(?:s\d{1,2})?(?:e(?:pisode)?|x)[ ._-]*\d{1,3}|[ ._]*(?:-|,|&|\+|to|and)[ ._]*(?:(?:s?\d{1,2}[xe]|e(?:pisode)?)[ ._-]*)?\d{1,3}\b)`)
	extraVideo       = regexp.MustCompile(`(?i)(?:^|[/ ._-])(?:samples?|trailers?|extras?|featurettes?|bonus|deleted[ ._-]scenes)(?:$|[/ ._-])`)
	splitDisc        = regexp.MustCompile(`(?i)\b(?:cd|disc|disk)[ ._-]*\d+\b`)
	numberedTrack    = regexp.MustCompile(`^[ ._-]*\d{1,3}(?:[ ._-]|$)`)
	episodeMarker    = regexp.MustCompile(`(?i)(?:\b|_)(?:s\d{1,2}[ ._-]*e|\d{1,2}x|e(?:pisode[ ._-]*)?)\d{1,3}(?:\b|_)`)
)

type seasonNumber struct {
	value   int
	present bool
}

// A range is not a usable season. Zero is a valid explicit season for specials.
const ambiguousSeason = -1

type episodeNumber struct {
	season  seasonNumber
	number  int
	present bool
}

type filePathInfo struct {
	torrentNameInfo
	extension                                  string
	compact                                    episodeNumber
	track, trailingNumber                      *int
	extra, split, multipleEpisodes, trackRange bool
	conflictingSeason, wordedEpisodePath       bool
}

// Mask entire date tokens so none of their numbers can become episode hints.
// Keep byte offsets and separators intact for parsing the original release name.
func maskEpisodeDates(name string) string {
	matches := episodeDate.FindAllStringIndex(strings.ReplaceAll(name, "_", " "), -1)
	if len(matches) == 0 {
		return name
	}
	masked := []byte(name)
	for _, match := range matches {
		for i := match[0]; i < match[1]; i++ {
			masked[i] = '#'
		}
	}
	return string(masked)
}

func parseTorrentFilePath(name string) filePathInfo {
	base := path.Base(name)
	episodeName := maskEpisodeDates(base)
	releaseStart := 0
	var track *int
	if prefix := trackPrefix.FindStringSubmatch(episodeName); prefix != nil {
		number := integer(prefix[1])
		track = &number
		// Only a dot followed by whitespace separates a track number from a title.
		if prefix[2] != "" {
			releaseStart = len(prefix[0])
		}
	} else if match := trackInTitle.FindStringSubmatch(episodeName); match != nil {
		number := integer(match[1])
		track = &number
	}
	facts := scanReleaseName(base[releaseStart:])
	info := filePathInfo{
		torrentNameInfo:  facts.torrentNameInfo,
		extension:        strings.ToLower(path.Ext(base)),
		track:            track,
		extra:            extraVideo.MatchString(name),
		split:            splitDisc.MatchString(name),
		multipleEpisodes: combinedEpisodes.MatchString(episodeName) || len(episodeMarker.FindAllStringIndex(episodeName, 2)) > 1 || facts.EpisodeFrom != facts.EpisodeTo,
		trackRange:       trackRange.MatchString(episodeName),
	}
	if info.episode.season.present {
		info.conflictingSeason = info.season.present && info.season.value != info.episode.season.value
		info.season = info.episode.season
	} else {
		for dir := path.Dir(name); dir != "." && dir != "/"; dir = path.Dir(dir) {
			season, worded := readFolderSeason(path.Base(dir))
			if !season.present {
				continue
			}
			if !info.season.present {
				info.season, info.wordedEpisodePath = season, worded
			} else if season.value != ambiguousSeason && info.season.value != season.value {
				info.conflictingSeason = true
			}
		}
	}
	// Treat a spelled-out episode prefix as a tag only with season evidence from the path.
	if !info.episode.present && info.season.present {
		if match := episodeFileName.FindStringSubmatch(episodeName[releaseStart:]); match != nil {
			episode := integer(match[1])
			info.episode = episodeNumber{number: episode, present: true}
			info.EpisodeFrom, info.EpisodeTo = episode, episode
			info.wordedEpisodePath = true
		}
	}
	if !facts.yearToken {
		folder := releaseSeparators.Replace(path.Base(path.Dir(name)))
		if years := bareYear.FindAllString(folder, 2); len(years) == 1 {
			info.YearFrom = integer(years[0])
			info.YearTo = info.YearFrom
		}
	}
	if match := compactEpisode.FindStringSubmatch(episodeName); match != nil {
		info.compact = episodeNumber{seasonNumber{integer(match[1]), true}, integer(match[2]), true}
	}
	if match := looseEpisode.FindStringSubmatch(episodeName); match != nil {
		number := integer(match[1])
		info.trailingNumber = &number
	}
	return info
}

func readDashedEpisode(name string) episodeNumber {
	if match := dashedEpisode.FindStringSubmatch(name); match != nil {
		return episodeNumber{seasonNumber{integer(match[1]), true}, integer(match[2]), true}
	}
	return episodeNumber{}
}

func readEpisodeTag(name string) (episodeNumber, int) {
	for _, pattern := range fullEpisodeTags {
		if match := pattern.FindStringSubmatchIndex(name); match != nil {
			return episodeNumber{
				seasonNumber{integer(name[match[2]:match[3]]), true},
				integer(name[match[4]:match[5]]), true,
			}, match[0]
		}
	}
	if match := episodeTag.FindStringSubmatchIndex(name); match != nil {
		return episodeNumber{number: integer(name[match[2]:match[3]]), present: true}, match[0]
	}
	return episodeNumber{}, -1
}

func readFolderSeason(name string) (season seasonNumber, worded bool) {
	if match := seriesFolder.FindStringSubmatch(name); match != nil {
		if match[2] != "" {
			return seasonNumber{ambiguousSeason, true}, true
		}
		return seasonNumber{integer(match[1]), true}, true
	}
	return readSeasonTag(name), false
}

func readSeasonTag(name string) seasonNumber {
	if seasonRange.MatchString(name) {
		return seasonNumber{ambiguousSeason, true}
	}
	tags := seasonTag.FindAllStringSubmatch(name, -1)
	if len(tags) == 0 {
		return seasonNumber{}
	}
	season := integer(tags[0][1])
	for _, tag := range tags[1:] {
		if integer(tag[1]) != season {
			return seasonNumber{ambiguousSeason, true}
		}
	}
	return seasonNumber{season, true}
}

func isVideoExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".mkv", ".mk3d", ".mp4", ".m4v", ".mov", ".avi":
		return true
	default:
		return false
	}
}

func trimVideoExtension(name string) string {
	if ext := path.Ext(name); isVideoExtension(ext) {
		return strings.TrimSuffix(name, ext)
	}
	return name
}
