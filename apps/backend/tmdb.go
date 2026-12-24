package main

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	tmdbBaseURL     = "https://api.themoviedb.org/3"
	tmdbLanguage    = "en-US"
	tmdbRecheckTTL  = 24 * time.Hour
	tmdbPageSize    = 20
	tmdbMaxPage     = 500
	tmdbLookupBatch = 8
)

// tmdbClient reads TMDB lists and resolves titles to IMDb codes through the
// tmdb_title table.
type tmdbClient struct {
	client *upstream
	store  *storage
	key    string
	now    func() time.Time
}

func newTMDBClient(client *upstream, store *storage, key string) *tmdbClient {
	return &tmdbClient{client: client, store: store, key: strings.TrimSpace(key), now: time.Now}
}

// tmdbItem is the shape shared by TMDB list, search, credit and find results.
type tmdbItem struct {
	ID           int64   `json:"id"`
	Title        string  `json:"title"`
	Name         string  `json:"name"`
	Overview     string  `json:"overview"`
	PosterPath   string  `json:"poster_path"`
	BackdropPath string  `json:"backdrop_path"`
	ReleaseDate  string  `json:"release_date"`
	FirstAirDate string  `json:"first_air_date"`
	Adult        bool    `json:"adult"`
	Popularity   float64 `json:"popularity"`
	VoteCount    int     `json:"vote_count"`
}

func (i tmdbItem) title() string {
	if i.Title != "" {
		return i.Title
	}
	return i.Name
}

func (i tmdbItem) date() string {
	if i.ReleaseDate != "" {
		return i.ReleaseDate
	}
	return i.FirstAirDate
}

type tmdbPage struct {
	Results []tmdbItem `json:"results"`
}

func tmdbKind(kind string) string {
	if kind == series {
		return "tv"
	}
	return movie
}

// list fetches a localized TMDB endpoint. path starts with a slash, like /trending/movie/week.
func (t *tmdbClient) list(ctx context.Context, path string, params url.Values, destination any) error {
	query := url.Values{"language": {tmdbLanguage}}
	for name, values := range params {
		query[name] = values
	}
	return t.get(ctx, path, query, destination)
}

// get accepts both a v3 API key and a v4 read access token.
func (t *tmdbClient) get(ctx context.Context, path string, params url.Values, destination any) error {
	token := ""
	if strings.Contains(t.key, ".") {
		token = t.key
	} else {
		params.Set("api_key", t.key)
	}
	return t.client.request(ctx, 8*time.Second, http.MethodGet, tmdbBaseURL+path, params, nil, "", token, destination)
}

// lookup returns the stored title, refreshing it from TMDB when it is missing or
// stale. Titles without an IMDb code are rechecked daily. Movies are rechecked
// daily while release checks still need them and no home release has passed.
func (t *tmdbClient) lookup(ctx context.Context, kind string, tmdbID int64, needRelease bool) (tmdbTitle, error) {
	stored, found, err := t.store.findTmdbTitle(ctx, kind, tmdbID)
	if err != nil {
		return stored, err
	}
	now := t.now()
	if found && !t.stale(stored, needRelease, now) {
		return stored, nil
	}
	fresh := tmdbTitle{Kind: kind, TmdbID: tmdbID, CheckedAt: now.UnixMilli()}
	if kind == movie {
		var response struct {
			ImdbCode     string `json:"imdb_id"`
			ReleaseDates struct {
				Results []struct {
					ReleaseDates []struct {
						Date string `json:"release_date"`
						Type int    `json:"type"`
					} `json:"release_dates"`
				} `json:"results"`
			} `json:"release_dates"`
		}
		path := fmt.Sprintf("/movie/%d", tmdbID)
		if err := t.get(ctx, path, url.Values{"append_to_response": {"release_dates"}}, &response); err != nil {
			return stored, err
		}
		fresh.ImdbCode = response.ImdbCode
		fresh.HasReleaseData = len(response.ReleaseDates.Results) > 0
		for _, country := range response.ReleaseDates.Results {
			for _, release := range country.ReleaseDates {
				at, err := time.Parse(time.RFC3339, release.Date)
				if err != nil {
					continue
				}
				fresh.FirstRelease = earliest(fresh.FirstRelease, at)
				// Types 4, 5 and 6 are digital, physical and TV releases.
				if release.Type >= 4 && release.Type <= 6 {
					fresh.HomeRelease = earliest(fresh.HomeRelease, at)
				}
			}
		}
	} else {
		var response struct {
			ImdbCode string `json:"imdb_id"`
		}
		if err := t.get(ctx, fmt.Sprintf("/tv/%d/external_ids", tmdbID), url.Values{}, &response); err != nil {
			return stored, err
		}
		fresh.ImdbCode = response.ImdbCode
	}
	if fresh.ImdbCode != "" && !imdbPattern.MatchString(fresh.ImdbCode) {
		fresh.ImdbCode = ""
	}
	if err := t.store.saveTmdbTitle(ctx, fresh); err != nil {
		return fresh, err
	}
	return fresh, nil
}

func (t *tmdbClient) stale(title tmdbTitle, needRelease bool, now time.Time) bool {
	due := now.Sub(time.UnixMilli(title.CheckedAt)) >= tmdbRecheckTTL
	if title.ImdbCode == "" {
		return due
	}
	settled := title.Kind != movie || (title.HomeRelease.Valid && title.HomeRelease.Int64 <= now.UnixMilli())
	return needRelease && !settled && due
}

func earliest(current sql.NullInt64, at time.Time) sql.NullInt64 {
	ms := at.UnixMilli()
	if !current.Valid || ms < current.Int64 {
		return sql.NullInt64{Int64: ms, Valid: true}
	}
	return current
}
