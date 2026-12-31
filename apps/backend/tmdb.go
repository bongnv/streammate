package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	tmdbBaseURL          = "https://api.themoviedb.org/3"
	tmdbLanguage         = "en-US"
	tmdbRecheckTTL       = 24 * time.Hour
	seriesRecheckTTL     = 7 * 24 * time.Hour
	slowSeriesRecheckTTL = 90 * 24 * time.Hour
	tmdbPageSize         = 20
	tmdbMaxPage          = 500
	tmdbLookupBatch      = 8
)

// tmdbClient reads TMDB lists and resolves titles to IMDb codes through the
// tmdb_title table.
type tmdbClient struct {
	pacer      *tmdbPacer
	background bool
	client     *upstream
	store      *storage
	key        string
	now        func() time.Time
}

func newTMDBClient(client *upstream, store *storage, key string) *tmdbClient {
	return &tmdbClient{pacer: &tmdbPacer{}, client: client, store: store, key: strings.TrimSpace(key), now: time.Now}
}

// tmdbItem is the shape shared by TMDB list, search, credit and find results.
type tmdbItem struct {
	ID           int64            `json:"id"`
	Title        string           `json:"title"`
	Name         string           `json:"name"`
	Overview     string           `json:"overview"`
	PosterPath   string           `json:"poster_path"`
	BackdropPath string           `json:"backdrop_path"`
	ReleaseDate  tmdbDate         `json:"release_date"`
	FirstAirDate tmdbDate         `json:"first_air_date"`
	Adult        bool             `json:"adult"`
	Popularity   float64          `json:"popularity"`
	GenreIDs     tmdbPositiveInts `json:"genre_ids"`
	VoteAverage  SafeFloat64      `json:"vote_average"`
	VoteCount    tmdbPositiveInt  `json:"vote_count"`
}

func (i tmdbItem) title() string {
	if i.Title != "" {
		return i.Title
	}
	return i.Name
}

// Optional vote counts, runtimes and genre IDs must not invalidate the entire page.
type tmdbPositiveInt int

func (v *tmdbPositiveInt) UnmarshalJSON(data []byte) error {
	*v = 0
	var n int
	if json.Unmarshal(data, &n) == nil && n > 0 {
		*v = tmdbPositiveInt(n)
	}
	return nil
}

type tmdbPositiveInts []tmdbPositiveInt

func (ids *tmdbPositiveInts) UnmarshalJSON(data []byte) error {
	var values []tmdbPositiveInt
	if json.Unmarshal(data, &values) != nil {
		values = nil
	}
	*ids = values
	return nil
}

// The movie release filter distinguishes a missing date from a nonempty
// invalid one. Neither produces a release date in the preview.
type tmdbDate struct {
	at       time.Time
	supplied bool
}

func parseTMDBDate(raw string) tmdbDate {
	at, _ := time.Parse(time.DateOnly, raw)
	return tmdbDate{at: at, supplied: raw != ""}
}

func (d *tmdbDate) UnmarshalJSON(data []byte) error {
	var raw string
	if json.Unmarshal(data, &raw) != nil {
		*d = tmdbDate{}
		return nil
	}
	*d = parseTMDBDate(raw)
	return nil
}

func (d tmdbDate) year() sql.NullInt64 {
	if d.at.IsZero() {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: int64(d.at.Year()), Valid: true}
}

// TMDB reports movie length in runtime and typical episode lengths in episode_run_time.
type tmdbRuntime struct {
	Runtime        tmdbPositiveInt  `json:"runtime"`
	EpisodeRunTime tmdbPositiveInts `json:"episode_run_time"`
}

func (r tmdbRuntime) minutes(kind string) int {
	if kind == series {
		for _, minutes := range r.EpisodeRunTime {
			if minutes > 0 {
				return int(minutes)
			}
		}
	}
	return int(r.Runtime)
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
	if err := t.pacer.wait(ctx, t.background); err != nil {
		return err
	}
	err := t.client.request(ctx, 8*time.Second, http.MethodGet, tmdbBaseURL+path, params, nil, "", token, destination)
	var failure *upstreamHTTPError
	if errors.As(err, &failure) && failure.status == http.StatusTooManyRequests {
		t.pacer.pause(failure.retryAfter)
	}
	return err
}

// lookup returns the stored title, refreshing it from TMDB when it is missing or
// stale. When a refresh fails it returns the stored title with the error.
func (t *tmdbClient) lookup(ctx context.Context, kind string, tmdbID int64, needRelease bool) (tmdbTitle, error) {
	stored, found, err := t.store.findTmdbTitle(ctx, kind, tmdbID)
	if err != nil || (found && !t.stale(stored, needRelease, t.now())) {
		return stored, err
	}
	return t.refresh(ctx, kind, strconv.FormatInt(tmdbID, 10), stored)
}

// lookupImdb returns the stored title with an IMDb code, refreshing it from TMDB
// when it is missing or stale. TMDB reads movies by IMDb code directly, while a
// series is first found to learn its TMDB ID. The title is empty when TMDB does
// not know the code. When a refresh fails it returns the stored title with the error.
func (t *tmdbClient) lookupImdb(ctx context.Context, kind, imdbCode string) (tmdbTitle, error) {
	stored, found, err := t.store.findTmdbTitleByImdb(ctx, kind, imdbCode)
	switch {
	case err != nil || (found && !t.stale(stored, false, t.now())):
		return stored, err
	case found:
		return t.refresh(ctx, kind, strconv.FormatInt(stored.TmdbID, 10), stored)
	case kind == movie:
		return t.refresh(ctx, movie, imdbCode, stored)
	}
	tmdbID, err := t.find(ctx, series, imdbCode)
	if err != nil || tmdbID == 0 {
		return stored, err
	}
	return t.lookup(ctx, series, tmdbID, false)
}

// find returns the TMDB ID of the first title with an IMDb code, or 0 when TMDB
// does not know it.
func (t *tmdbClient) find(ctx context.Context, kind, imdbCode string) (int64, error) {
	var found struct {
		Movies []tmdbItem `json:"movie_results"`
		Series []tmdbItem `json:"tv_results"`
	}
	if err := t.list(ctx, "/find/"+imdbCode, url.Values{"external_source": {"imdb_id"}}, &found); err != nil {
		return 0, err
	}
	results := found.Movies
	if kind == series {
		results = found.Series
	}
	if len(results) == 0 || results[0].ID <= 0 {
		return 0, nil
	}
	return results[0].ID, nil
}

// refresh fetches a title from TMDB and stores it. id is a TMDB ID, or for
// movies also an IMDb code. When the fetch fails it returns stored with the error.
func (t *tmdbClient) refresh(ctx context.Context, kind, id string, stored tmdbTitle) (tmdbTitle, error) {
	fresh := tmdbTitle{Kind: kind, CheckedAt: t.now().UnixMilli()}
	if kind == movie {
		var response struct {
			tmdbRuntime
			ID           int64  `json:"id"`
			ImdbCode     string `json:"imdb_id"`
			Title        string `json:"title"`
			ReleaseDate  string `json:"release_date"`
			ReleaseDates struct {
				Results []struct {
					ReleaseDates []struct {
						Date string `json:"release_date"`
						Type int    `json:"type"`
					} `json:"release_dates"`
				} `json:"results"`
			} `json:"release_dates"`
		}
		if err := t.list(ctx, "/movie/"+id, url.Values{"append_to_response": {"release_dates"}}, &response); err != nil {
			return stored, err
		}
		fresh.TmdbID = response.ID
		fresh.RuntimeMinutes = response.minutes(kind)
		fresh.ImdbCode = response.ImdbCode
		fresh.Title = response.Title
		fresh.FirstYear = dateYear(response.ReleaseDate)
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
			tmdbRuntime
			ID           int64  `json:"id"`
			Name         string `json:"name"`
			FirstAirDate string `json:"first_air_date"`
			tmdbAirSchedule
			Status      string `json:"status"`
			ExternalIDs struct {
				ImdbCode string `json:"imdb_id"`
			} `json:"external_ids"`
		}
		if err := t.list(ctx, "/tv/"+id, url.Values{"append_to_response": {"external_ids"}}, &response); err != nil {
			return stored, err
		}
		fresh.TmdbID = response.ID
		fresh.RuntimeMinutes = response.minutes(kind)
		fresh.ImdbCode = response.ExternalIDs.ImdbCode
		fresh.Title = response.Name
		fresh.Status = response.Status
		fresh.FirstYear = dateYear(response.FirstAirDate)
		response.tmdbAirSchedule.applyTo(&fresh)
	}
	if fresh.TmdbID <= 0 {
		return stored, fmt.Errorf("TMDB %s %s has no ID", kind, id)
	}
	if fresh.ImdbCode != "" && !imdbPattern.MatchString(fresh.ImdbCode) {
		fresh.ImdbCode = ""
	}
	if fresh.RuntimeMinutes == 0 && fresh.TmdbID == stored.TmdbID {
		fresh.RuntimeMinutes = stored.RuntimeMinutes
	}
	if err := t.store.saveTmdbTitle(ctx, fresh); err != nil {
		return fresh, err
	}
	return fresh, nil
}

// stale reports whether a stored title needs a refresh. Titles saved before
// they kept a title, and series without a status, are refreshed right away.
// Ended and inactive series with an IMDb code refresh after 90 days. Other
// series refresh weekly.
// Movies without an IMDb code are rechecked daily, and so are movies that
// release checks still need while no home release has passed.
func (t *tmdbClient) stale(title tmdbTitle, needRelease bool, now time.Time) bool {
	age := now.Sub(time.UnixMilli(title.CheckedAt))
	if title.Title == "" {
		return true
	}
	if title.Kind == series {
		switch {
		case title.Status == "":
			return true
		case title.ImdbCode != "" && (seriesEnded(title.Status) || seriesInactive(title, now)):
			return age >= slowSeriesRecheckTTL
		default:
			return age >= seriesRecheckTTL
		}
	}
	due := age >= tmdbRecheckTTL
	if title.ImdbCode == "" {
		return due
	}
	settled := title.HomeRelease.Valid && title.HomeRelease.Int64 <= now.UnixMilli()
	return needRelease && !settled && due
}

func seriesInactive(title tmdbTitle, now time.Time) bool {
	// The cutoff year may contain episodes less than two years old.
	return title.LastYear.Valid && title.HasNextEpisode.Valid && !title.HasNextEpisode.Bool &&
		title.LastYear.Int64 < int64(now.UTC().Year()-2)
}

func earliest(current sql.NullInt64, at time.Time) sql.NullInt64 {
	ms := at.UnixMilli()
	if !current.Valid || ms < current.Int64 {
		return sql.NullInt64{Int64: ms, Valid: true}
	}
	return current
}
