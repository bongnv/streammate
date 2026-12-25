package main

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

func TestInactiveSeriesRefresh(t *testing.T) {
	now := catalogNow
	const imdb = "tt2387761"
	updates := 0
	fake := &fakeTMDB{t: t, calls: map[string]int{}, routes: map[string]func(*http.Request) (int, string){
		"/tv/337563": func(*http.Request) (int, string) {
			updates++
			if updates == 1 {
				return 200, `{"id":337563,"name":"Breaking Bad: Original Minisodes","status":"Returning Series","first_air_date":"2009-02-17","last_air_date":"2009-02-17","next_episode_to_air":null,"external_ids":{"imdb_id":"tt2387761"}}`
			}
			return 200, `{"id":337563,"name":"Breaking Bad: Original Minisodes","status":"Returning Series","first_air_date":"2009-02-17","last_air_date":"2009-02-17","next_episode_to_air":{"id":345,"air_date":"2025-10-25"},"external_ids":{"imdb_id":"tt2387761"}}`
		},
	}}
	client := newTMDBClient(testUpstream(fake.serve), testStore(t, ":memory:"), "v4.token")
	client.now = func() time.Time { return now }
	check := func(wantCalls int) {
		t.Helper()
		title, err := client.lookupImdb(t.Context(), series, imdb)
		if err != nil || title.Status != "Returning Series" || releaseInfo(series, title.FirstYear, title.LastYear, title.Status) != "2009–" {
			t.Fatalf("series = %+v, %v", title, err)
		}
		if got := fake.count("/tv/337563"); got != wantCalls {
			t.Fatalf("TMDB series calls = %d, want %d at %v", got, wantCalls, now)
		}
	}
	if _, err := client.lookup(t.Context(), series, 337563, false); err != nil {
		t.Fatal(err)
	}
	now = catalogNow.Add(7 * 24 * time.Hour)
	check(1)
	now = catalogNow.Add(90*24*time.Hour - time.Millisecond)
	check(1)
	now = catalogNow.Add(90 * 24 * time.Hour)
	check(2)
	now = now.Add(7 * 24 * time.Hour)
	check(3)
}

func TestInactiveSeriesRequiresKnownSchedule(t *testing.T) {
	now := time.Date(2026, 6, 15, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name     string
		payload  string
		imdb     string
		wantSlow bool
	}{
		{"last eligible year", `{"last_air_date":"2023-12-31","next_episode_to_air":null}`, "tt1", true},
		{"cutoff year still refreshes weekly", `{"last_air_date":"2024-01-01","next_episode_to_air":null}`, "tt1", false},
		{"upcoming episode", `{"last_air_date":"2009-02-17","next_episode_to_air":{"id":345}}`, "tt1", false},
		{"last air date missing", `{"next_episode_to_air":null}`, "tt1", false},
		{"last air date malformed", `{"last_air_date":2009,"next_episode_to_air":null}`, "tt1", false},
		{"schedule missing", `{"last_air_date":"2009-02-17"}`, "tt1", false},
		{"schedule malformed", `{"last_air_date":"2009-02-17","next_episode_to_air":[]}`, "tt1", false},
		{"legacy row", `{}`, "tt1", false},
		{"IMDb ID missing", `{"last_air_date":"2009-02-17","next_episode_to_air":null}`, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var schedule tmdbAirSchedule
			if err := json.Unmarshal([]byte(tc.payload), &schedule); err != nil {
				t.Fatal(err)
			}
			title := tmdbTitle{Kind: series, Title: "Example", ImdbCode: tc.imdb, Status: "Returning Series",
				CheckedAt: now.Add(-7 * 24 * time.Hour).UnixMilli()}
			schedule.applyTo(&title)
			if stale := (&tmdbClient{}).stale(title, false, now); stale == tc.wantSlow {
				t.Errorf("stale after 7 days = %t, want %t", stale, !tc.wantSlow)
			}
		})
	}
}
