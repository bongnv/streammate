package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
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

type metaSearch struct {
	endpoint string
	fetch    fetcher
	keywords []keywordProvider
	cache    []cacheProvider
}

var nonTitleCharacters = regexp.MustCompile(`[^a-zA-Z0-9]+`)

func normalizeTitle(title string) string {
	return strings.ToLower(nonTitleCharacters.ReplaceAllString(title, ""))
}

func (m *metaSearch) search(ctx context.Context, target media, scope searchScope) ([]torrent, error) {
	var response struct {
		Meta *struct {
			Name        string          `json:"name"`
			ReleaseInfo string          `json:"releaseInfo"`
			Year        json.RawMessage `json:"year"`
		} `json:"meta"`
	}
	endpoint, err := url.JoinPath(m.endpoint, target.Kind, target.ImdbCode+".json")
	if err != nil {
		return nil, err
	}
	if err := fetchJSON(ctx, m.fetch, endpoint, nil, &response); err != nil {
		return nil, err
	}
	if response.Meta == nil {
		return nil, fmt.Errorf("Cinemeta did not return metadata for %s", target.ImdbCode)
	}
	name := response.Meta.Name
	if name == "" {
		name = "Unknown"
	}
	rawYear := response.Meta.ReleaseInfo
	if rawYear == "" {
		rawYear = strings.Trim(string(response.Meta.Year), `"`)
	}
	from, to, _ := strings.Cut(strings.ReplaceAll(rawYear, "–", "-"), "-")
	fromYear := int(parseInteger(from))
	toYear := int(parseInteger(to))
	if target.Kind == movie {
		toYear = fromYear
	}
	if toYear == 0 {
		toYear = time.Now().Year()
	}
	keywords := []string{fmt.Sprintf("%s %d", name, fromYear), name}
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
		meta := parseMetadata(item.Name)
		if meta.YearFrom > toYear || (meta.YearTo > 0 && meta.YearTo < fromYear) ||
			normalizeTitle(meta.Title) != normalized || (target.Kind == movie && meta.SeasonFrom > 0) {
			continue
		}
		out = append(out, item)
	}
	return out, nil
}
