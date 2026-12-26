package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type zileanAdapter struct {
	endpoint string
	fetch    fetcher
}

func (a zileanAdapter) byIMDb(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	var rows []struct {
		Hash string      `json:"info_hash"`
		Name string      `json:"raw_title"`
		Size SafeFloat64 `json:"size"`
	}
	err := fetchJSON(ctx, a.fetch, a.endpoint, url.Values{"imdbId": {target.ImdbCode}}, &rows)
	out := make([]torrent, 0, len(rows))
	for _, row := range rows {
		if !row.Size.Valid || row.Size.Value <= 0 {
			continue
		}
		out = append(out, torrent{row.Hash, row.Name, row.Size.Value, 1})
	}
	return out, err
}

type ytsAdapter struct {
	endpoint string
	fetch    fetcher
}

func (a ytsAdapter) byIMDb(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	var rows struct {
		Data struct {
			Movie struct {
				Title    string `json:"title"`
				Year     int    `json:"year"`
				Torrents []struct {
					Hash    string  `json:"hash"`
					Quality string  `json:"quality"`
					Type    string  `json:"type"`
					Codec   string  `json:"video_codec"`
					Audio   string  `json:"audio_channels"`
					Size    float64 `json:"size_bytes"`
					Seeds   int64   `json:"seeds"`
				} `json:"torrents"`
			} `json:"movie"`
		} `json:"data"`
	}
	err := fetchJSON(ctx, a.fetch, a.endpoint, url.Values{"imdb_id": {target.ImdbCode}}, &rows)
	movie := rows.Data.Movie
	out := make([]torrent, 0, len(movie.Torrents))
	for _, row := range movie.Torrents {
		// Scene style, so the parser reads YTS as the release group.
		year := ""
		if movie.Year > 0 {
			year = strconv.Itoa(movie.Year)
		}
		parts := []string{movie.Title, year, row.Quality,
			map[string]string{"web": "WEBRip", "bluray": "BluRay"}[strings.ToLower(row.Type)], row.Codec, row.Audio}
		name := strings.Join(slices.DeleteFunc(parts, func(part string) bool { return part == "" }), ".") + "-YTS"
		out = append(out, torrent{row.Hash, name, row.Size, row.Seeds})
	}
	return out, err
}

var (
	torrentioSize  = regexp.MustCompile(`(?i)💾 ([0-9.]+ [GMK]B)`)
	torrentioSeeds = regexp.MustCompile(`👤 ([0-9]+)`)
	integerPrefix  = regexp.MustCompile(`^[+-]?\d+`)
)

func parseInteger(value string) int64 {
	n, _ := strconv.ParseInt(integerPrefix.FindString(strings.TrimSpace(value)), 10, 64)
	return n
}

type torrentioAdapter struct {
	endpoint string
	fetch    fetcher
}

func (a torrentioAdapter) byIMDb(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	id := target.ImdbCode
	if target.Kind == series {
		id += fmt.Sprintf(":%d:%d", target.Season, target.Episode)
	}
	endpoint, err := url.JoinPath(a.endpoint, target.Kind, id+".json")
	if err != nil {
		return nil, err
	}
	var response struct {
		Streams []struct {
			Hash  string `json:"infoHash"`
			Title string `json:"title"`
		} `json:"streams"`
	}
	err = fetchJSON(ctx, a.fetch, endpoint, nil, &response)
	out := make([]torrent, 0, len(response.Streams))
	for _, row := range response.Streams {
		name, _, _ := strings.Cut(row.Title, "\n")
		var size float64
		var seeds int64
		if match := torrentioSize.FindStringSubmatch(row.Title); match != nil {
			number, unit, _ := strings.Cut(match[1], " ")
			parsed, _ := strconv.ParseFloat(number, 64)
			size = float64(int64(parsed * map[string]float64{"GB": 1 << 30, "MB": 1 << 20, "KB": 1 << 10}[strings.ToUpper(unit)]))
		}
		if match := torrentioSeeds.FindStringSubmatch(row.Title); match != nil {
			seeds = parseInteger(match[1])
		}
		out = append(out, torrent{row.Hash, name, size, seeds})
	}
	return out, err
}

type eztvAdapter struct {
	endpoint string
	fetch    fetcher
}

func (a eztvAdapter) byIMDb(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	const perPage = 100
	var out []torrent
	for page := 1; page <= 2; page++ {
		var response struct {
			Torrents []struct {
				Hash  string      `json:"hash"`
				Name  string      `json:"title"`
				Size  json.Number `json:"size_bytes"`
				Seeds int64       `json:"seeds"`
			} `json:"torrents"`
		}
		params := url.Values{"imdb_id": {target.ImdbCode[2:]}, "limit": {strconv.Itoa(perPage)}, "page": {strconv.Itoa(page)}}
		if err := fetchJSON(ctx, a.fetch, a.endpoint, params, &response); err != nil {
			return out, fmt.Errorf("page %d: %w", page, err)
		}
		for _, row := range response.Torrents {
			out = append(out, torrent{row.Hash, row.Name, float64(parseInteger(string(row.Size))), row.Seeds})
		}
		if len(response.Torrents) < perPage {
			break
		}
	}
	return out, nil
}

type tpbAdapter struct {
	endpoint string
	fetch    fetcher
}

func (a tpbAdapter) byIMDb(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	return a.query(ctx, target.ImdbCode, "")
}

func (a tpbAdapter) byKeyword(ctx context.Context, keyword string, target media) ([]torrent, error) {
	categories := "200,205,208,212,299"
	if target.Kind == movie {
		categories = "200,201,203,207,211,299"
	}
	return a.query(ctx, keyword, categories)
}

func (a tpbAdapter) query(ctx context.Context, keyword, categories string) ([]torrent, error) {
	params := url.Values{"q": {keyword}, "orderBy": {"seeds"}, "sortBy": {"desc"}}
	if categories != "" {
		params.Set("cat", categories)
	}
	var response []struct {
		Hash    string `json:"info_hash"`
		Name    string `json:"name"`
		Size    string `json:"size"`
		Seeders string `json:"seeders"`
	}
	err := fetchJSON(ctx, a.fetch, a.endpoint, params, &response)
	out := make([]torrent, 0, len(response))
	for _, row := range response {
		out = append(out, torrent{row.Hash, row.Name, float64(parseInteger(row.Size)), parseInteger(row.Seeders)})
	}
	return out, err
}
