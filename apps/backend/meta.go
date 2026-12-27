package main

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/text/language"
)

const (
	metaCastLimit = 20
	// TMDB accepts at most 20 append_to_response items per request.
	tmdbAppendLimit = 20
)

// metaRoute serves /meta/{kind}/{tt}.json and rejects other IDs before the
// addon key is checked.
func (s *server) metaRoute(run func(http.ResponseWriter, *http.Request, media) error) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		target := media{Kind: routeParam(r, "kind")}
		code, ok := strings.CutSuffix(routeParam(r, "file"), ".json")
		target.ImdbCode = code
		if !ok || (target.Kind != movie && target.Kind != series) || !imdbPattern.MatchString(code) {
			notFound(w)
			return nil
		}
		return s.addon(true, func(w http.ResponseWriter, r *http.Request, _ addonConfig) error {
			return run(w, r, target)
		})(w, r)
	}
}

func (s *server) meta(w http.ResponseWriter, r *http.Request, target media) error {
	details, episodes, err := s.tmdb.details(r.Context(), target.Kind, target.ImdbCode)
	if err != nil {
		return err
	}
	if details == nil {
		// No TMDB match lets the client ask the next meta addon.
		notFound(w)
		return nil
	}
	w.Header().Set("Cache-Control", "public, max-age=86400, stale-if-error=604800")
	writeJSON(w, 200, map[string]metaDetail{"meta": buildMeta(target, details, episodes, s.tmdb.now())})
	return nil
}

type tmdbCredit struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Character   string `json:"character"`
	Job         string `json:"job"`
	ProfilePath string `json:"profile_path"`
}

type tmdbPosterPath string

var posterPathPattern = regexp.MustCompile(`(?i)^/[a-z0-9_-]+\.(jpe?g|png|webp)$`)

func (path *tmdbPosterPath) UnmarshalJSON(data []byte) error {
	var value string
	*path = ""
	if json.Unmarshal(data, &value) == nil && posterPathPattern.MatchString(value) {
		*path = tmdbPosterPath(value)
	}
	return nil
}

type tmdbSeason struct {
	SeasonNumber int            `json:"season_number"`
	PosterPath   tmdbPosterPath `json:"poster_path"`
}

type tmdbEpisode struct {
	SeasonNumber  int      `json:"season_number"`
	EpisodeNumber int      `json:"episode_number"`
	Name          string   `json:"name"`
	Overview      string   `json:"overview"`
	StillPath     string   `json:"still_path"`
	AirDate       tmdbDate `json:"air_date"`
	Runtime       int      `json:"runtime"`
}

// Details may omit the IMDb code. Only a valid code can contradict a stored mapping.
type tmdbImdbCode string

func (code *tmdbImdbCode) UnmarshalJSON(data []byte) error {
	var value string
	*code = ""
	if json.Unmarshal(data, &value) == nil && imdbPattern.MatchString(value) {
		*code = tmdbImdbCode(value)
	}
	return nil
}

type tmdbExternalIDs struct {
	ImdbCode tmdbImdbCode `json:"imdb_id"`
}

func (ids *tmdbExternalIDs) UnmarshalJSON(data []byte) error {
	type fields tmdbExternalIDs
	if json.Unmarshal(data, (*fields)(ids)) != nil {
		*ids = tmdbExternalIDs{}
	}
	return nil
}

type languageCode string

func (code *languageCode) UnmarshalJSON(data []byte) error {
	*code = ""
	var value string
	if json.Unmarshal(data, &value) != nil || len(value) != 2 {
		return nil
	}
	if base, err := language.ParseBase(value); err == nil {
		*code = languageCode(base.String())
	}
	return nil
}

type tmdbDetails struct {
	OriginalLanguage languageCode    `json:"original_language"`
	ImdbCode         tmdbImdbCode    `json:"imdb_id"`
	ExternalIDs      tmdbExternalIDs `json:"external_ids"`
	ID               int64           `json:"id"`
	Title            string          `json:"title"`
	Name             string          `json:"name"`
	Overview         string          `json:"overview"`
	PosterPath       string          `json:"poster_path"`
	BackdropPath     string          `json:"backdrop_path"`
	ReleaseDate      tmdbDate        `json:"release_date"`
	FirstAirDate     tmdbDate        `json:"first_air_date"`
	tmdbAirSchedule
	Status string `json:"status"`
	tmdbRuntime
	VoteAverage SafeFloat64     `json:"vote_average"`
	VoteCount   tmdbPositiveInt `json:"vote_count"`
	CreatedBy   []tmdbCredit    `json:"created_by"`
	Genres      []struct {
		Name string `json:"name"`
	} `json:"genres"`
	ProductionCountries []struct {
		Name string `json:"name"`
	} `json:"production_countries"`
	Seasons []tmdbSeason `json:"seasons"`
	Credits struct {
		Cast []tmdbCredit `json:"cast"`
		Crew []tmdbCredit `json:"crew"`
	} `json:"credits"`
	Videos struct {
		Results []struct {
			Key      string `json:"key"`
			Name     string `json:"name"`
			Site     string `json:"site"`
			Type     string `json:"type"`
			Language string `json:"iso_639_1"`
		} `json:"results"`
	} `json:"videos"`
	Images struct {
		Logos []struct {
			FilePath    string  `json:"file_path"`
			Language    string  `json:"iso_639_1"`
			VoteAverage float64 `json:"vote_average"`
		} `json:"logos"`
	} `json:"images"`
	ReleaseDates struct {
		Results []struct {
			Country      string `json:"iso_3166_1"`
			ReleaseDates []struct {
				Certification string `json:"certification"`
			} `json:"release_dates"`
		} `json:"results"`
	} `json:"release_dates"`
	ContentRatings struct {
		Results []struct {
			Country string `json:"iso_3166_1"`
			Rating  string `json:"rating"`
		} `json:"results"`
	} `json:"content_ratings"`
}

// details finds the TMDB title for an IMDb code and fetches its details, credits,
// videos, logos and certifications. Series also get every season's episodes.
// It returns nil details when TMDB has no title of this kind for the code.
func (t *tmdbClient) details(ctx context.Context, kind, imdbCode string) (*tmdbDetails, []tmdbEpisode, error) {
	details, err := t.titleDetails(ctx, kind, imdbCode)
	if err != nil || details == nil {
		return nil, nil, err
	}
	if kind != series {
		if err := t.store.rememberMovieDetails(ctx, details.ID, imdbCode, details.minutes(movie)); err != nil {
			log.Printf("store TMDB movie %d: %v", details.ID, err)
		}
		return details, nil, nil
	}
	t.rememberSeries(ctx, details.ID, imdbCode, details)
	episodes, err := t.episodes(ctx, fmt.Sprintf("/tv/%d", details.ID), details.Seasons)
	if err != nil {
		return nil, nil, err
	}
	return details, episodes, nil
}

// Reuse only the ID, not the title's release or schedule data. Fetch current
// details even when the catalog row is due for a refresh.
func (t *tmdbClient) titleDetails(ctx context.Context, kind, imdbCode string) (*tmdbDetails, error) {
	stored, found, err := t.store.findTmdbTitleByImdb(ctx, kind, imdbCode)
	if err != nil {
		log.Printf("look up stored TMDB %s %s: %v", kind, imdbCode, err)
	}
	if found && stored.TmdbID > 0 {
		details, err := t.fetchDetails(ctx, kind, stored.TmdbID, true)
		if err != nil {
			if httpErr, ok := errors.AsType[*upstreamHTTPError](err); !ok || httpErr.status != http.StatusNotFound {
				return nil, err
			}
		} else if details.matches(stored.TmdbID, imdbCode) {
			return details, nil
		}
	}
	tmdbID, err := t.find(ctx, kind, imdbCode)
	if err != nil || tmdbID == 0 || (found && tmdbID == stored.TmdbID) {
		return nil, err
	}
	details, err := t.fetchDetails(ctx, kind, tmdbID, false)
	if err != nil {
		return nil, err
	}
	if !details.matches(tmdbID, imdbCode) {
		return nil, fmt.Errorf("TMDB %s %d does not match %s", kind, tmdbID, imdbCode)
	}
	if found {
		if err := t.store.clearTmdbMapping(ctx, stored); err != nil {
			log.Printf("clear invalid TMDB %s %d mapping: %v", kind, stored.TmdbID, err)
		}
	}
	return details, nil
}

func (d *tmdbDetails) matches(tmdbID int64, imdbCode string) bool {
	code := cmp.Or(d.ImdbCode, d.ExternalIDs.ImdbCode)
	return d.ID == tmdbID && (code == "" || string(code) == imdbCode)
}

func (t *tmdbClient) fetchDetails(ctx context.Context, kind string, tmdbID int64, verifyMapping bool) (*tmdbDetails, error) {
	extras := "release_dates"
	if kind == series {
		extras = "content_ratings"
		// Movies include imdb_id directly. Series expose it through external_ids.
		if verifyMapping {
			extras += ",external_ids"
		}
	}
	path := fmt.Sprintf("/%s/%d", tmdbKind(kind), tmdbID)
	params := url.Values{
		"append_to_response":     {"credits,videos,images," + extras},
		"include_image_language": {"en,null"},
		"include_video_language": {"en,null"},
	}
	var details tmdbDetails
	if err := t.list(ctx, path, params, &details); err != nil {
		return nil, err
	}
	return &details, nil
}

// rememberSeries updates the stored title and schedule when details are fetched,
// without waiting for the next catalog refresh.
func (t *tmdbClient) rememberSeries(ctx context.Context, tmdbID int64, imdbCode string, d *tmdbDetails) {
	title := tmdbTitle{
		Kind: series, TmdbID: tmdbID, ImdbCode: imdbCode, Title: d.Name, Status: d.Status, CheckedAt: t.now().UnixMilli(),
		FirstYear: d.FirstAirDate.year(), RuntimeMinutes: d.minutes(series),
	}
	d.tmdbAirSchedule.applyTo(&title)
	if err := t.store.saveTmdbTitle(ctx, title); err != nil {
		log.Printf("store TMDB series %d: %v", tmdbID, err)
	}
}

// episodes fetches seasons through append_to_response, up to 20 seasons per
// request, and returns their episodes in season and episode order.
func (t *tmdbClient) episodes(ctx context.Context, path string, seasons []tmdbSeason) ([]tmdbEpisode, error) {
	var batches [][]string
	for start := 0; start < len(seasons); start += tmdbAppendLimit {
		batch := []string{}
		for _, season := range seasons[start:min(start+tmdbAppendLimit, len(seasons))] {
			batch = append(batch, "season/"+strconv.Itoa(season.SeasonNumber))
		}
		batches = append(batches, batch)
	}
	results := make([][]tmdbEpisode, len(batches))
	failures := make([]error, len(batches))
	var wait sync.WaitGroup
	for i, batch := range batches {
		wait.Go(func() {
			var response map[string]json.RawMessage
			if failures[i] = t.list(ctx, path, url.Values{"append_to_response": {strings.Join(batch, ",")}}, &response); failures[i] != nil {
				return
			}
			for _, key := range batch {
				raw, ok := response[key]
				if !ok {
					continue
				}
				var season struct {
					Episodes []tmdbEpisode `json:"episodes"`
				}
				if err := json.Unmarshal(raw, &season); err != nil {
					failures[i] = fmt.Errorf("TMDB %s %s: %w", path, key, err)
					return
				}
				results[i] = append(results[i], season.Episodes...)
			}
		})
	}
	wait.Wait()
	var episodes []tmdbEpisode
	for i := range batches {
		if failures[i] != nil {
			return nil, failures[i]
		}
		episodes = append(episodes, results[i]...)
	}
	slices.SortStableFunc(episodes, func(a, b tmdbEpisode) int {
		return cmp.Or(cmp.Compare(a.SeasonNumber, b.SeasonNumber), cmp.Compare(a.EpisodeNumber, b.EpisodeNumber))
	})
	return episodes, nil
}

type metaPerson struct {
	Name      string `json:"name"`
	Character string `json:"character,omitempty"`
	Photo     string `json:"photo,omitempty"`
	TmdbID    int64  `json:"tmdbId,omitempty"`
}

// metaExtras follows the app_extras shape that Nuvio reads for cast photos,
// cast pages, the age rating badge and season tabs.
type metaExtras struct {
	Cast          []metaPerson   `json:"cast"`
	Directors     []metaPerson   `json:"directors"`
	Writers       []metaPerson   `json:"writers"`
	Certification string         `json:"certification,omitempty"`
	SeasonPosters map[int]string `json:"seasonPosters,omitempty"`
}

type metaTrailer struct {
	Source string `json:"source"`
	Type   string `json:"type"`
	Name   string `json:"name,omitempty"`
}

type metaVideo struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Season    int    `json:"season"`
	Episode   int    `json:"episode"`
	Overview  string `json:"overview,omitempty"`
	Thumbnail string `json:"thumbnail,omitempty"`
	Released  string `json:"released,omitempty"`
	Runtime   string `json:"runtime,omitempty"`
	Available bool   `json:"available"`
}

type metaBehaviorHints struct {
	DefaultVideoID     string `json:"defaultVideoId,omitempty"`
	HasScheduledVideos bool   `json:"hasScheduledVideos"`
}

type metaDetail struct {
	ID            string            `json:"id"`
	ImdbID        string            `json:"imdb_id"`
	Language      languageCode      `json:"language,omitempty"`
	Type          string            `json:"type"`
	Name          string            `json:"name"`
	Poster        string            `json:"poster,omitempty"`
	Background    string            `json:"background,omitempty"`
	Logo          string            `json:"logo,omitempty"`
	Description   string            `json:"description,omitempty"`
	ReleaseInfo   string            `json:"releaseInfo,omitempty"`
	Released      string            `json:"released,omitempty"`
	Status        string            `json:"status,omitempty"`
	Runtime       string            `json:"runtime,omitempty"`
	Genres        []string          `json:"genres,omitempty"`
	ImdbRating    string            `json:"imdbRating,omitempty"`
	Country       string            `json:"country,omitempty"`
	Director      []string          `json:"director,omitempty"`
	Writer        []string          `json:"writer,omitempty"`
	Cast          []string          `json:"cast,omitempty"`
	Trailers      []metaTrailer     `json:"trailers,omitempty"`
	Videos        []metaVideo       `json:"videos,omitempty"`
	BehaviorHints metaBehaviorHints `json:"behaviorHints"`
	AppExtras     metaExtras        `json:"app_extras"`
}

// buildMeta maps TMDB details to a Stremio meta object.
func buildMeta(target media, d *tmdbDetails, episodes []tmdbEpisode, now time.Time) metaDetail {
	date := cmp.Or(d.ReleaseDate, d.FirstAirDate)
	meta := metaDetail{
		ID:          target.ImdbCode,
		ImdbID:      target.ImdbCode,
		Language:    d.OriginalLanguage,
		Type:        target.Kind,
		Name:        cmp.Or(d.Title, d.Name),
		Poster:      tmdbImage("w500", d.PosterPath),
		Background:  tmdbImage("w1280", d.BackdropPath),
		Logo:        tmdbLogo(d),
		Description: d.Overview,
		ReleaseInfo: releaseInfo(target.Kind, date.year(), d.LastYear.NullInt64, d.Status),
		Released:    date.releasedAt(),
		Status:      d.Status,
		ImdbRating:  ratingText(d.VoteAverage, d.VoteCount),
		Runtime:     runtimeText(d.minutes(target.Kind)),
		Trailers:    tmdbTrailers(d),
	}
	for _, g := range d.Genres {
		meta.Genres = append(meta.Genres, g.Name)
	}
	countries := []string{}
	for _, c := range d.ProductionCountries {
		countries = append(countries, c.Name)
	}
	meta.Country = strings.Join(countries, ", ")

	extras := metaExtras{
		Directors:     crew(d.Credits.Crew, "Director", "Director"),
		Writers:       crew(d.Credits.Crew, "Writer", "Writer", "Screenplay"),
		Cast:          []metaPerson{},
		Certification: certification(target.Kind, d),
	}
	for _, creator := range d.CreatedBy {
		extras.Cast = append(extras.Cast, person(creator, "Creator"))
		meta.Writer = append(meta.Writer, creator.Name)
	}
	for _, member := range d.Credits.Cast[:min(metaCastLimit, len(d.Credits.Cast))] {
		extras.Cast = append(extras.Cast, person(member, member.Character))
		meta.Cast = append(meta.Cast, member.Name)
	}
	for _, director := range extras.Directors {
		meta.Director = append(meta.Director, director.Name)
	}
	for _, writer := range extras.Writers {
		if !slices.Contains(meta.Writer, writer.Name) {
			meta.Writer = append(meta.Writer, writer.Name)
		}
	}
	meta.AppExtras = extras

	if target.Kind == movie {
		meta.BehaviorHints.DefaultVideoID = target.ImdbCode
		return meta
	}
	meta.BehaviorHints.HasScheduledVideos = true
	meta.AppExtras.SeasonPosters = make(map[int]string)
	for _, season := range d.Seasons {
		if season.SeasonNumber >= 0 && season.PosterPath != "" {
			meta.AppExtras.SeasonPosters[season.SeasonNumber] = tmdbImage("w342", string(season.PosterPath))
		}
	}
	for _, e := range episodes {
		video := metaVideo{
			ID:        fmt.Sprintf("%s:%d:%d", target.ImdbCode, e.SeasonNumber, e.EpisodeNumber),
			Title:     cmp.Or(e.Name, fmt.Sprintf("Episode %d", e.EpisodeNumber)),
			Season:    e.SeasonNumber,
			Episode:   e.EpisodeNumber,
			Overview:  e.Overview,
			Thumbnail: tmdbImage("w300", e.StillPath),
			Released:  e.AirDate.releasedAt(),
			Runtime:   runtimeText(e.Runtime),
		}
		video.Available = !e.AirDate.at.IsZero() && !e.AirDate.at.After(now)
		meta.Videos = append(meta.Videos, video)
	}
	return meta
}

func tmdbImage(size, path string) string {
	if path == "" {
		return ""
	}
	return tmdbImageURL + size + path
}

// releaseInfo is the release year, or for series the years they aired, like
// 2008–2013, or 2008– while they still air. Catalog previews and title details
// both use it so they show the same years.
func releaseInfo(kind string, first, last sql.NullInt64, status string) string {
	if !first.Valid {
		return ""
	}
	from := strconv.FormatInt(first.Int64, 10)
	if kind == movie {
		return from
	}
	if !seriesEnded(status) {
		return from + "–"
	}
	if last.Valid && last.Int64 != first.Int64 {
		return from + "–" + strconv.FormatInt(last.Int64, 10)
	}
	return from
}

func seriesEnded(status string) bool {
	return status == "Ended" || status == "Canceled"
}

// dateYear reads the year of a TMDB date like 1999-10-20. A missing or
// malformed date has no year.
func dateYear(date string) sql.NullInt64 {
	return parseTMDBDate(date).year()
}

func (d tmdbDate) releasedAt() string {
	if d.at.IsZero() {
		return ""
	}
	return d.at.Format(time.RFC3339)
}

// The addon field is named imdbRating, but the score comes from TMDB.
func ratingText(average SafeFloat64, count tmdbPositiveInt) string {
	if count == 0 || !average.Valid || average.Value <= 0 || average.Value > 10 {
		return ""
	}
	return strconv.FormatFloat(average.Value, 'f', 1, 64)
}

func runtimeText(minutes int) string {
	if minutes <= 0 {
		return ""
	}
	return strconv.Itoa(minutes) + " min"
}

// tmdbLogo picks the best voted English logo, then the best voted logo without a language.
func tmdbLogo(d *tmdbDetails) string {
	for _, language := range []string{"en", ""} {
		best, score := "", -1.0
		for _, logo := range d.Images.Logos {
			if logo.Language == language && logo.FilePath != "" && logo.VoteAverage > score {
				best, score = logo.FilePath, logo.VoteAverage
			}
		}
		if best != "" {
			return tmdbImage("w500", best)
		}
	}
	return ""
}

// tmdbTrailers lists YouTube trailers, English ones first, then those without a language.
func tmdbTrailers(d *tmdbDetails) []metaTrailer {
	var english, other []metaTrailer
	for _, video := range d.Videos.Results {
		if video.Site != "YouTube" || video.Type != "Trailer" || video.Key == "" {
			continue
		}
		trailer := metaTrailer{Source: video.Key, Type: "Trailer", Name: video.Name}
		if video.Language == "en" {
			english = append(english, trailer)
		} else {
			other = append(other, trailer)
		}
	}
	return append(english, other...)
}

// crew lists the people with one of the crew jobs once each, in credit order,
// with role as their character.
func crew(members []tmdbCredit, role string, jobs ...string) []metaPerson {
	people := []metaPerson{}
	seen := map[int64]bool{}
	for _, member := range members {
		if slices.Contains(jobs, member.Job) && member.Name != "" && !seen[member.ID] {
			seen[member.ID] = true
			people = append(people, person(member, role))
		}
	}
	return people
}

func person(credit tmdbCredit, character string) metaPerson {
	return metaPerson{Name: credit.Name, Character: character, Photo: tmdbImage("w185", credit.ProfilePath), TmdbID: credit.ID}
}

// certification is the Australian age rating, or empty when TMDB has none.
func certification(kind string, d *tmdbDetails) string {
	if kind == series {
		for _, rating := range d.ContentRatings.Results {
			if rating.Country == catalogRegion && rating.Rating != "" {
				return rating.Rating
			}
		}
		return ""
	}
	for _, country := range d.ReleaseDates.Results {
		if country.Country != catalogRegion {
			continue
		}
		for _, release := range country.ReleaseDates {
			if release.Certification != "" {
				return release.Certification
			}
		}
	}
	return ""
}
