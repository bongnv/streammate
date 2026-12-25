package main

import (
	"database/sql"
	"encoding/json"
	"time"
)

// tmdbAirSchedule is shared by the series lookup and details responses.
type tmdbAirSchedule struct {
	LastAirDate tmdbAirDate     `json:"last_air_date"`
	NextEpisode tmdbNextEpisode `json:"next_episode_to_air"`
}

type tmdbAirDate struct{ time.Time }

func (d *tmdbAirDate) UnmarshalJSON(data []byte) error {
	var date string
	*d = tmdbAirDate{}
	if json.Unmarshal(data, &date) == nil {
		if at, err := time.Parse(time.DateOnly, date); err == nil && at.Year() > 0 {
			d.Time = at
		}
	}
	return nil
}

func (d tmdbAirDate) year() sql.NullInt64 {
	if d.IsZero() {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: int64(d.Year()), Valid: true}
}

type tmdbNextEpisode struct{ sql.NullBool }

func (e *tmdbNextEpisode) UnmarshalJSON(data []byte) error {
	*e = tmdbNextEpisode{}
	// Only explicit null confirms there is no upcoming episode. Missing or
	// malformed schedule data leaves the normal refresh interval in place.
	if string(data) == "null" {
		e.Valid = true
		return nil
	}
	var episode struct {
		ID int64 `json:"id"`
	}
	if json.Unmarshal(data, &episode) == nil && episode.ID > 0 {
		e.NullBool = sql.NullBool{Bool: true, Valid: true}
	}
	return nil
}

func (s tmdbAirSchedule) applyTo(title *tmdbTitle) {
	title.LastYear = s.LastAirDate.year()
	if !s.LastAirDate.IsZero() {
		title.LastAirAt = sql.NullInt64{Int64: s.LastAirDate.UnixMilli(), Valid: true}
	} else {
		title.LastAirAt = sql.NullInt64{}
	}
	title.HasNextEpisode = s.NextEpisode.NullBool
}
