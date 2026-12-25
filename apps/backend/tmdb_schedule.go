package main

import (
	"database/sql"
	"encoding/json"
)

// tmdbAirSchedule is shared by the series lookup and details responses.
type tmdbAirSchedule struct {
	LastYear    tmdbAirYear     `json:"last_air_date"`
	NextEpisode tmdbNextEpisode `json:"next_episode_to_air"`
}

type tmdbAirYear struct{ sql.NullInt64 }

func (y *tmdbAirYear) UnmarshalJSON(data []byte) error {
	*y = tmdbAirYear{}
	var date string
	if json.Unmarshal(data, &date) == nil {
		if year := dateYear(date); year.Int64 > 0 {
			y.NullInt64 = year
		}
	}
	return nil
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
	title.LastYear = s.LastYear.NullInt64
	title.HasNextEpisode = s.NextEpisode.NullBool
}
