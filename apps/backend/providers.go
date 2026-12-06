package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

func newProviders(client *upstream, box *torBox, scrapingKey, magnetzKey string) [4][]provider {
	scraper := &scraper{upstream: client, key: strings.TrimSpace(scrapingKey), gate: make(chan struct{}, 1)}
	stremThru := torznab{client, "https://stremthru.13377001.xyz/v0/torznab/api", ""}
	bitmagnet := torznab{client, "https://bitmagnetfortheweebs.midnightignite.me/torznab/api", ""}
	imdb := []provider{{"StremThru Torznab", stremThru.byIMDb}, {"Bitmagnet Torznab", bitmagnet.byIMDb}}
	magnetzKey = strings.TrimSpace(magnetzKey)
	if magnetzKey != "" {
		magnetz := torznab{client, "https://magnetz.eu/api/torznab", magnetzKey}
		imdb = append(imdb, provider{"Magnetz Torznab", magnetz.byIMDb})
	}

	meta := &metaSearch{client: client, scraper: scraper, bitmagnet: bitmagnet, box: box, publicMagnetz: magnetzKey == ""}
	build := func(extras ...provider) []provider {
		providers := append([]provider(nil), imdb...)
		providers = append(providers, extras...)
		return append(providers, provider{"MetaSearch", meta.fetch})
	}
	zilean := provider{"Zilean", client.zilean}
	torrentio := provider{"Torrentio", scraper.torrentio}
	tpb := provider{"TPB", scraper.tpbIMDb}
	return [4][]provider{
		build(zilean, provider{"EZTV", scraper.eztv}, tpb),
		build(),
		build(torrentio),
		build(zilean, torrentio, provider{"YTS", client.yts}, tpb),
	}
}

func (u *upstream) zilean(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	var rows []struct {
		Hash string      `json:"info_hash"`
		Name string      `json:"raw_title"`
		Size SafeFloat64 `json:"size"`
	}
	err := u.getJSON(ctx, "https://zileanfortheweebs.midnightignite.me/dmm/filtered", url.Values{"imdbId": {target.ImdbCode}}, &rows)
	out := make([]torrent, 0, len(rows))
	for _, row := range rows {
		if !row.Size.Valid || row.Size.Value <= 0 {
			continue
		}
		out = append(out, torrent{row.Hash, row.Name, row.Size.Value, 1})
	}
	return out, err
}

func (u *upstream) yts(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	var rows struct {
		Data struct {
			Movie struct {
				Title    string `json:"title"`
				Year     int    `json:"year"`
				Torrents []struct {
					Hash    string      `json:"hash"`
					Quality string      `json:"quality"`
					Type    string      `json:"type"`
					Codec   string      `json:"video_codec"`
					Audio   string      `json:"audio_channels"`
					Repack  json.Number `json:"is_repack"`
					Size    float64     `json:"size_bytes"`
					Seeds   int64       `json:"seeds"`
				} `json:"torrents"`
			} `json:"movie"`
		} `json:"data"`
	}
	err := u.getJSON(ctx, "https://yts.lt/api/v2/movie_details.json", url.Values{"imdb_id": {target.ImdbCode}}, &rows)
	movie := rows.Data.Movie
	out := make([]torrent, 0, len(movie.Torrents))
	for _, row := range movie.Torrents {
		name := fmt.Sprintf("%s (%d) [%s] [%s] [%s] [%s] [YTS.MX]", movie.Title, movie.Year, row.Quality, row.Type, row.Codec, row.Audio)
		if row.Repack == "1" {
			name += " [REPACK]"
		}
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

func (s *scraper) torrentio(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	id := target.ImdbCode
	if target.Kind == series {
		id += fmt.Sprintf(":%d:%d", target.Season, target.Episode)
	}
	endpoint := "https://torrentio.strem.fun/qualityfilter=threed,scr,cam/stream/" + target.Kind + "/" + id + ".json"
	var response struct {
		Streams []struct {
			Hash  string `json:"infoHash"`
			Title string `json:"title"`
		} `json:"streams"`
	}
	err := s.get(ctx, endpoint, &response)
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

func (s *scraper) eztv(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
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
		endpoint := fmt.Sprintf("https://eztv.yt/api/get-torrents?imdb_id=%s&limit=%d&page=%d", target.ImdbCode[2:], perPage, page)
		if err := s.get(ctx, endpoint, &response); err != nil {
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

func (s *scraper) tpbIMDb(ctx context.Context, target media, _ searchScope) ([]torrent, error) {
	return s.tpb(ctx, target.ImdbCode, "")
}

func (s *scraper) tpb(ctx context.Context, keyword, categories string) ([]torrent, error) {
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
	err := s.get(ctx, endpointWithQuery("https://apibay.org/q.php", params), &response)
	out := make([]torrent, 0, len(response))
	for _, row := range response {
		out = append(out, torrent{row.Hash, row.Name, float64(parseInteger(row.Size)), parseInteger(row.Seeders)})
	}
	return out, err
}

func (u *upstream) magnetz(ctx context.Context, keyword string) ([]torrent, error) {
	var response struct {
		Data []struct {
			Hash    string  `json:"info_hash"`
			Name    string  `json:"name"`
			Size    float64 `json:"size"`
			Seeders int64   `json:"seeders"`
		} `json:"data"`
	}
	err := u.getJSON(ctx, "https://magnetz.eu/api/magnets/search", url.Values{"query": {keyword}}, &response)
	out := make([]torrent, 0, len(response.Data))
	for _, row := range response.Data {
		out = append(out, torrent{row.Hash, row.Name, row.Size, row.Seeders})
	}
	return out, err
}

type metaSearch struct {
	client        *upstream
	scraper       *scraper
	bitmagnet     torznab
	box           *torBox
	publicMagnetz bool
}

var nonTitleCharacters = regexp.MustCompile(`[^a-zA-Z0-9]+`)

func normalizeTitle(title string) string {
	return strings.ToLower(nonTitleCharacters.ReplaceAllString(title, ""))
}

func (m *metaSearch) fetch(ctx context.Context, target media, scope searchScope) ([]torrent, error) {
	var response struct {
		Meta *struct {
			Name        string          `json:"name"`
			ReleaseInfo string          `json:"releaseInfo"`
			Year        json.RawMessage `json:"year"`
		} `json:"meta"`
	}
	endpoint := "https://v3-cinemeta.strem.io/meta/" + target.Kind + "/" + target.ImdbCode + ".json"
	if err := m.client.getJSON(ctx, endpoint, nil, &response); err != nil {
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
	categories := "200,205,208,212,299"
	if target.Kind == movie {
		categories = "200,201,203,207,211,299"
	}
	var requests []searchTask
	for _, keyword := range keywords {
		requests = append(requests, searchTask{"TPB keyword", func() ([]torrent, error) {
			return m.scraper.tpb(ctx, keyword, categories)
		}})
	}
	for _, keyword := range keywords {
		requests = append(requests, searchTask{"Bitmagnet keyword", func() ([]torrent, error) {
			return m.bitmagnet.query(ctx, url.Values{"t": {"search"}, "q": {keyword}})
		}})
	}
	if m.publicMagnetz {
		for _, keyword := range keywords {
			requests = append(requests, searchTask{"Magnetz keyword", func() ([]torrent, error) {
				return m.client.magnetz(ctx, keyword)
			}})
		}
	}
	requests = append(requests, searchTask{"TorBox account", func() ([]torrent, error) {
		account, err := m.box.myTorrents(ctx)
		out := make([]torrent, 0, len(account))
		for _, row := range account {
			out = append(out, torrent{row.Hash, row.Name, row.Size, 1})
		}
		return out, err
	}})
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
