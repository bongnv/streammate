package main

import (
	"context"
	"fmt"
	"log"
	"regexp"
	"strings"
	"time"
)

type keywordProvider struct {
	name   string
	search func(context.Context, string, media) ([]torrent, error)
}

type cacheProvider struct {
	name   string
	search func(context.Context) ([]torrent, error)
}

// metaSearch searches keyword sources and cached torrents by the title and
// years TMDB knows for an IMDb code, keeping torrents whose names match them.
type metaSearch struct {
	titles   *tmdbClient
	keywords []keywordProvider
	cache    []cacheProvider
}

var nonTitleCharacters = regexp.MustCompile(`[^a-zA-Z0-9]+`)

func normalizeTitle(title string) string {
	return strings.ToLower(nonTitleCharacters.ReplaceAllString(title, ""))
}

// airedYears is the range of years a title released or aired in. from is 0 when
// the first year is unknown. A series that still airs, or a title whose end is
// unknown, runs to the current year.
func airedYears(title tmdbTitle, now time.Time) (from, to int) {
	from = int(title.FirstYear.Int64)
	switch {
	case title.Kind == movie && from > 0:
		return from, from
	case title.Kind == series && seriesEnded(title.Status) && title.LastYear.Valid:
		return from, int(title.LastYear.Int64)
	}
	return from, now.Year()
}

func (m *metaSearch) search(ctx context.Context, target media, scope searchScope) ([]torrent, error) {
	title, err := m.titles.lookupImdb(ctx, target.Kind, target.ImdbCode)
	if title.Title == "" {
		if err == nil {
			err = fmt.Errorf("TMDB has no title for %s", target.ImdbCode)
		}
		return nil, err
	}
	if err != nil {
		log.Printf("refresh TMDB %s %s: %v", target.Kind, target.ImdbCode, err)
	}
	name := title.Title
	fromYear, toYear := airedYears(title, m.titles.now())
	keywords := []string{name}
	if fromYear > 0 {
		keywords = []string{fmt.Sprintf("%s %d", name, fromYear), name}
	}
	switch scope {
	case seasonPack:
		keywords = []string{fmt.Sprintf("%s S%02d", name, target.Season)}
	case episodeSearch:
		keywords = []string{fmt.Sprintf("%s S%02dE%02d", name, target.Season, target.Episode)}
	}
	var requests []searchTask
	for _, source := range m.keywords {
		for _, keyword := range keywords {
			requests = append(requests, searchTask{source.name, func() ([]torrent, error) {
				return source.search(ctx, keyword, target)
			}})
		}
	}
	for _, source := range m.cache {
		requests = append(requests, searchTask{source.name, func() ([]torrent, error) {
			return source.search(ctx)
		}})
	}
	var out []torrent
	normalized := normalizeTitle(name)
	for _, item := range parallelSearch(target.ImdbCode, requests) {
		meta := parseTorrentName(item.Name).metadata
		if meta.YearFrom > toYear || (meta.YearTo > 0 && meta.YearTo < fromYear) ||
			normalizeTitle(meta.Title) != normalized || (target.Kind == movie && meta.SeasonFrom > 0) {
			continue
		}
		out = append(out, item)
	}
	return out, nil
}
