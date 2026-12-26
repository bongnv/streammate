package main

import (
	"cmp"
	"context"
	"log"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

type tmdbPerson struct {
	ID          int64      `json:"id"`
	Name        string     `json:"name"`
	ProfilePath string     `json:"profile_path"`
	Popularity  float64    `json:"popularity"`
	KnownFor    []tmdbItem `json:"known_for"`
}

// search finds titles by IMDb ID, title or a well known person's name. Titles
// that match the query exactly come first, then the person's credits, then the
// other title matches. It reports false when the person search failed.
func (t *tmdbClient) search(ctx context.Context, kind, query string) ([]tmdbItem, bool, error) {
	tk := tmdbKind(kind)
	if code := strings.ToLower(query); imdbPattern.MatchString(code) {
		var response struct {
			Movies []tmdbItem `json:"movie_results"`
			Series []tmdbItem `json:"tv_results"`
		}
		if err := t.list(ctx, "/find/"+code, url.Values{"external_source": {"imdb_id"}}, &response); err != nil {
			return nil, false, err
		}
		if kind == movie {
			return response.Movies, true, nil
		}
		return response.Series, true, nil
	}
	params := url.Values{"query": {query}, "page": {"1"}, "include_adult": {"false"}}
	var credits []tmdbItem
	personErr := make(chan error, 1)
	go func() {
		var err error
		credits, err = t.personCredits(ctx, tk, query)
		personErr <- err
	}()
	var titles tmdbPage
	titleErr := t.list(ctx, "/search/"+tk, params, &titles)
	found := true
	if err := <-personErr; err != nil {
		log.Printf("search TMDB people for %q: %v", query, err)
		found = false
	}
	if titleErr != nil {
		return nil, false, titleErr
	}
	wanted := normalizeName(query)
	var exact, other []tmdbItem
	for _, item := range titles.Results {
		if normalizeName(item.title()) == wanted {
			exact = append(exact, item)
		} else {
			other = append(other, item)
		}
	}
	seen := map[int64]bool{}
	var results []tmdbItem
	for _, item := range slices.Concat(exact, credits, other) {
		if !seen[item.ID] {
			seen[item.ID] = true
			results = append(results, item)
		}
	}
	return results, found, nil
}

// personCredits returns the credits of the person famousPerson accepts, sorted
// by popularity. Little known people are ignored so a title query
// that happens to be a name does not pull in unrelated credits.
func (t *tmdbClient) personCredits(ctx context.Context, tk, query string) ([]tmdbItem, error) {
	var people struct {
		Results []tmdbPerson `json:"results"`
	}
	params := url.Values{"query": {query}, "page": {"1"}, "include_adult": {"false"}}
	if err := t.list(ctx, "/search/person", params, &people); err != nil {
		return nil, err
	}
	person, ok := famousPerson(people.Results, query)
	if !ok {
		return nil, nil
	}
	var credits struct {
		Cast []tmdbItem `json:"cast"`
		Crew []tmdbItem `json:"crew"`
	}
	path := "/person/" + strconv.FormatInt(person.ID, 10) + "/" + tk + "_credits"
	if err := t.list(ctx, path, url.Values{}, &credits); err != nil {
		return nil, err
	}
	items := slices.Concat(credits.Cast, credits.Crew)
	slices.SortStableFunc(items, func(a, b tmdbItem) int { return cmp.Compare(b.Popularity, a.Popularity) })
	return items, nil
}

// famousPerson picks the most popular person named exactly like the query and
// accepts them only if they are well known.
func famousPerson(people []tmdbPerson, query string) (tmdbPerson, bool) {
	wanted := normalizeName(query)
	matches := slices.DeleteFunc(slices.Clone(people), func(p tmdbPerson) bool { return normalizeName(p.Name) != wanted })
	if len(matches) == 0 {
		return tmdbPerson{}, false
	}
	person := slices.MaxFunc(matches, func(a, b tmdbPerson) int { return cmp.Compare(a.Popularity, b.Popularity) })
	var votes tmdbPositiveInt
	for _, item := range person.KnownFor {
		votes = max(votes, item.VoteCount)
	}
	return person, person.ProfilePath != "" && person.Popularity >= 1.5 && votes >= 100
}

// normalizeName lowercases a name and drops accents and punctuation, so
// "Amélie" matches "amelie" and "Spider-Man" matches "spiderman".
func normalizeName(name string) string {
	var b strings.Builder
	space := false
	for _, r := range norm.NFD.String(strings.ToLower(name)) {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			if space && b.Len() > 0 {
				b.WriteByte(' ')
			}
			space = false
			b.WriteRune(r)
		case unicode.IsSpace(r):
			space = true
		}
	}
	return b.String()
}
