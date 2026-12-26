package main

import (
	"cmp"
	"context"
	"database/sql"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	catalogRegion   = "AU"
	searchCatalogID = "streammate.search"
	searchLimit     = 25
	tmdbImageURL    = "https://image.tmdb.org/t/p/"
)

type catalogSource int

const (
	popularSource catalogSource = iota
	trendingSource
	streamingSource
)

// catalogDefinition is one home board row. Each row is listed for movies and series.
type catalogDefinition struct {
	id, name string
	source   catalogSource
	provider int // TMDB watch provider for streaming rows
}

var catalogDefinitions = []catalogDefinition{
	{id: "streammate.popular", name: "Popular", source: popularSource},
	{id: "streammate.trending", name: "Trending", source: trendingSource},
	{id: "streammate.netflix", name: "Netflix", source: streamingSource, provider: 8},
	{id: "streammate.disney", name: "Disney+", source: streamingSource, provider: 337},
	{id: "streammate.hbo", name: "HBO Max", source: streamingSource, provider: 1899},
	{id: "streammate.prime", name: "Prime Video", source: streamingSource, provider: 119},
	{id: "streammate.apple", name: "Apple TV", source: streamingSource, provider: 350},
	{id: "streammate.paramount", name: "Paramount+", source: streamingSource, provider: 2303},
}

type genre struct {
	id   int
	name string
}

// catalogGenres are the TMDB genre lists for en-US.
var catalogGenres = map[string][]genre{
	movie: {
		{28, "Action"}, {12, "Adventure"}, {16, "Animation"}, {35, "Comedy"}, {80, "Crime"},
		{99, "Documentary"}, {18, "Drama"}, {10751, "Family"}, {14, "Fantasy"}, {36, "History"},
		{27, "Horror"}, {10402, "Music"}, {9648, "Mystery"}, {10749, "Romance"},
		{878, "Science Fiction"}, {10770, "TV Movie"}, {53, "Thriller"}, {10752, "War"}, {37, "Western"},
	},
	series: {
		{10759, "Action & Adventure"}, {16, "Animation"}, {35, "Comedy"}, {80, "Crime"},
		{99, "Documentary"}, {18, "Drama"}, {10751, "Family"}, {10762, "Kids"}, {9648, "Mystery"},
		{10763, "News"}, {10764, "Reality"}, {10765, "Sci-Fi & Fantasy"}, {10766, "Soap"},
		{10767, "Talk"}, {10768, "War & Politics"}, {37, "Western"},
	},
}

func manifestCatalogs() []map[string]any {
	catalogs := make([]map[string]any, 0, 2*len(catalogDefinitions)+2)
	for _, definition := range catalogDefinitions {
		for _, kind := range []string{movie, series} {
			extra := []map[string]any{}
			if definition.source != trendingSource {
				names := make([]string, 0, len(catalogGenres[kind]))
				for _, g := range catalogGenres[kind] {
					names = append(names, g.name)
				}
				extra = append(extra, map[string]any{"name": "genre", "options": names})
			}
			extra = append(extra, map[string]any{"name": "skip"})
			catalogs = append(catalogs, map[string]any{"type": kind, "id": definition.id, "name": definition.name, "extra": extra})
		}
	}
	for _, kind := range []string{movie, series} {
		catalogs = append(catalogs, map[string]any{
			"type": kind, "id": searchCatalogID, "name": "Search",
			"extra": []map[string]any{{"name": "search", "isRequired": true}},
		})
	}
	return catalogs
}

type catalogRequest struct {
	kind       string
	definition catalogDefinition
	search     string // set for the search catalog
	genre      int
	skip       int
}

// parseCatalog reads /catalog/{kind}/{id}.json and /catalog/{kind}/{id}/{extra}.json.
func parseCatalog(r *http.Request) (catalogRequest, bool) {
	request := catalogRequest{kind: routeParam(r, "kind")}
	if request.kind != movie && request.kind != series {
		return request, false
	}
	id, extra, ok := routeParam(r, "catalog"), "", false
	if id == "" {
		if id, ok = strings.CutSuffix(routeParam(r, "file"), ".json"); !ok {
			return request, false
		}
	} else {
		// Use the escaped segment so encoded "&", "=", "/" and "+" in a search survive.
		path := r.URL.EscapedPath()
		if extra, ok = strings.CutSuffix(path[strings.LastIndex(path, "/")+1:], ".json"); !ok {
			return request, false
		}
	}
	values, err := url.ParseQuery(extra)
	if err != nil {
		return request, false
	}
	if skip := values.Get("skip"); skip != "" {
		if request.skip, err = strconv.Atoi(skip); err != nil || !digits.MatchString(skip) {
			return request, false
		}
	}
	if id == searchCatalogID {
		request.search = strings.TrimSpace(values.Get("search"))
		return request, request.search != ""
	}
	found := false
	for _, definition := range catalogDefinitions {
		if definition.id == id {
			request.definition, found = definition, true
		}
	}
	if !found {
		return request, false
	}
	if name := values.Get("genre"); name != "" && request.definition.source != trendingSource {
		for _, g := range catalogGenres[request.kind] {
			if g.name == name {
				request.genre = g.id
			}
		}
		if request.genre == 0 {
			return request, false
		}
	}
	return request, true
}

// catalogRoute rejects unknown catalogs before the addon key is checked.
func (s *server) catalogRoute(run func(http.ResponseWriter, *http.Request, catalogRequest) error) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		request, ok := parseCatalog(r)
		if !ok {
			notFound(w)
			return nil
		}
		return s.addon(true, func(w http.ResponseWriter, r *http.Request, _ addonConfig) error {
			return run(w, r, request)
		})(w, r)
	}
}

func genreNames(kind string, ids tmdbPositiveInts) []string {
	// Keep TMDB order: some clients show only the first genre.
	var names []string
	for _, id := range ids {
		for _, g := range catalogGenres[kind] {
			if g.id == int(id) {
				names = append(names, g.name)
				break
			}
		}
	}
	return names
}

type metaPreview struct {
	ID          string   `json:"id"`
	ImdbID      string   `json:"imdb_id"`
	Type        string   `json:"type"`
	Name        string   `json:"name"`
	Poster      string   `json:"poster,omitempty"`
	Background  string   `json:"background,omitempty"`
	ReleaseInfo string   `json:"releaseInfo,omitempty"`
	Description string   `json:"description,omitempty"`
	Genres      []string `json:"genres,omitempty"`
	ImdbRating  string   `json:"imdbRating,omitempty"`
	Status      string   `json:"status,omitempty"`
	Released    string   `json:"released,omitempty"`
	Runtime     string   `json:"runtime,omitempty"`
}

func (s *server) catalog(w http.ResponseWriter, r *http.Request, request catalogRequest) error {
	var metas []metaPreview
	complete := true
	if request.search != "" {
		items, found, err := s.tmdb.search(r.Context(), request.kind, request.search)
		if err != nil {
			return err
		}
		metas, complete = s.tmdb.previews(r.Context(), request.kind, items, true, searchLimit)
		complete = complete && found
	} else if page := (request.skip+tmdbPageSize-1)/tmdbPageSize + 1; page <= tmdbMaxPage {
		items, err := s.tmdb.browse(r.Context(), request, page)
		if err != nil {
			return err
		}
		metas, complete = s.tmdb.previews(r.Context(), request.kind, items, request.definition.source == trendingSource, len(items))
	}
	if metas == nil {
		metas = []metaPreview{}
	}
	if complete && len(metas) > 0 {
		w.Header().Set("Cache-Control", "public, max-age=86400, stale-if-error=604800")
	}
	writeJSON(w, 200, map[string][]metaPreview{"metas": metas})
	return nil
}

// browse fetches one TMDB page for a home board row.
func (t *tmdbClient) browse(ctx context.Context, request catalogRequest, page int) ([]tmdbItem, error) {
	kind := tmdbKind(request.kind)
	params := url.Values{"page": {strconv.Itoa(page)}}
	path := "/trending/" + kind + "/week"
	if request.definition.source != trendingSource {
		path = "/discover/" + kind
		params.Set("sort_by", "popularity.desc")
		params.Set("include_adult", "false")
		if request.genre != 0 {
			params.Set("with_genres", strconv.Itoa(request.genre))
		}
		released := "first_air_date.lte"
		if kind == movie {
			released = "primary_release_date.lte"
		}
		if request.definition.source == popularSource && kind == movie {
			params.Set("with_release_type", "4|5|6")
			released = "release_date.lte"
		}
		params.Set(released, t.now().UTC().Format(time.DateOnly))
		if request.definition.source == streamingSource {
			params.Set("watch_region", catalogRegion)
			params.Set("with_watch_providers", strconv.Itoa(request.definition.provider))
			params.Set("with_watch_monetization_types", "flatrate|free|ads")
			params.Set("vote_count.gte", "10")
		}
	}
	var response tmdbPage
	if err := t.list(ctx, path, params, &response); err != nil {
		return nil, err
	}
	return response.Results, nil
}

type releaseVerdict int

const (
	releaseKeep releaseVerdict = iota
	releaseHide
	releaseCheck // decide with the stored release dates
)

// movieVerdict applies the list date part of the release rule.
func movieVerdict(date tmdbDate, now time.Time) releaseVerdict {
	if !date.supplied {
		return releaseCheck
	}
	at := date.at
	switch {
	case at.IsZero():
		return releaseKeep
	case at.After(now):
		return releaseHide
	case now.Sub(at) >= 365*24*time.Hour:
		return releaseKeep
	}
	return releaseCheck
}

// movieOut applies the release dates part of the rule. Movies without release
// data are kept. Otherwise a home release must have happened, and when TMDB has
// no list date the first release must have happened too.
func movieOut(date tmdbDate, title tmdbTitle, now time.Time) bool {
	if !title.HasReleaseData {
		return true
	}
	ms := now.UnixMilli()
	home := title.HomeRelease.Valid && title.HomeRelease.Int64 <= ms
	if !date.supplied {
		return home && title.FirstRelease.Valid && title.FirstRelease.Int64 <= ms
	}
	return home
}

// previews maps TMDB items to Stremio previews with IMDb IDs, keeping their
// order and stopping at limit. It reports false when a lookup failed.
func (t *tmdbClient) previews(ctx context.Context, kind string, items []tmdbItem, checkRelease bool, limit int) ([]metaPreview, bool) {
	now := t.now()
	metas := make([]metaPreview, 0, min(limit, len(items)))
	complete := true
	for start := 0; start < len(items) && len(metas) < limit; start += tmdbLookupBatch {
		batch := items[start:min(start+tmdbLookupBatch, len(items))]
		results := make([]*metaPreview, len(batch))
		failed := make([]bool, len(batch))
		var wait sync.WaitGroup
		for i, item := range batch {
			wait.Go(func() {
				preview, err := t.preview(ctx, kind, item, checkRelease, now)
				if err != nil {
					log.Printf("look up TMDB %s %d: %v", kind, item.ID, err)
					failed[i] = true
				}
				results[i] = preview
			})
		}
		wait.Wait()
		for i, preview := range results {
			complete = complete && !failed[i]
			if preview != nil && len(metas) < limit {
				metas = append(metas, *preview)
			}
		}
	}
	return metas, complete
}

func (t *tmdbClient) preview(ctx context.Context, kind string, item tmdbItem, checkRelease bool, now time.Time) (*metaPreview, error) {
	if item.Adult || item.ID <= 0 {
		return nil, nil
	}
	verdict := releaseKeep
	if checkRelease {
		if kind == movie {
			verdict = movieVerdict(item.ReleaseDate, now)
		} else if item.FirstAirDate.at.After(now) {
			verdict = releaseHide
		}
	}
	if verdict == releaseHide {
		return nil, nil
	}
	title, err := t.lookup(ctx, kind, item.ID, verdict == releaseCheck)
	// A series whose refresh failed keeps its stored row, so a TMDB outage does
	// not hide titles that were already known. The error still marks the
	// response incomplete.
	if title.ImdbCode == "" || (err != nil && kind != series) {
		return nil, err
	}
	if verdict == releaseCheck && !movieOut(item.ReleaseDate, title, now) {
		return nil, nil
	}
	date := cmp.Or(item.ReleaseDate, item.FirstAirDate)
	preview := &metaPreview{
		ID:          title.ImdbCode,
		ImdbID:      title.ImdbCode,
		Type:        kind,
		Name:        item.title(),
		Description: item.Overview,
		Poster:      tmdbImage("w500", item.PosterPath),
		Background:  tmdbImage("w1280", item.BackdropPath),
		Genres:      genreNames(kind, item.GenreIDs),
		ImdbRating:  ratingText(item.VoteAverage, item.VoteCount),
		Released:    date.releasedAt(),
		Runtime:     runtimeText(title.RuntimeMinutes),
	}
	if kind == series && title.Status != "" {
		preview.Status = title.Status
		preview.ReleaseInfo = releaseInfo(series, title.FirstYear, title.LastYear, title.Status)
	} else {
		preview.ReleaseInfo = releaseInfo(movie, date.year(), sql.NullInt64{}, "")
	}
	return preview, err
}
