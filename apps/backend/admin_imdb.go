package main

import (
	"net/http"
	"strings"
)

type imdbLookupDTO struct {
	ImdbCode      string          `json:"imdbCode"`
	Details       *imdbDetailsDTO `json:"details,omitempty"`
	LastIndexedAt string          `json:"lastIndexedAt,omitempty"`
	Torrents      []torrentDTO    `json:"torrents"`
}

type imdbDetailsDTO struct {
	Kind           string `json:"kind"`
	Title          string `json:"title,omitempty"`
	Year           int64  `json:"year,omitempty"`
	RuntimeMinutes int    `json:"runtimeMinutes,omitempty"`
}

func (s *server) lookupImdb(w http.ResponseWriter, r *http.Request) error {
	id, err := adminImdb(routeParam(r, "code"))
	if err != nil {
		return err
	}
	ctx := r.Context()
	rows, err := s.store.listTorrents(ctx, id, true)
	if err != nil {
		return err
	}
	result := imdbLookupDTO{ImdbCode: adminImdbCode(id), Torrents: torrentsDTO(rows)}
	if id != 0 {
		for _, kind := range []string{movie, series} {
			title, found, err := s.store.findTmdbTitleByImdb(ctx, kind, result.ImdbCode)
			if err != nil {
				return err
			}
			if found {
				result.Details = toImdbDetails(title)
				break
			}
		}
		indexed, err := s.store.latestImdbIndex(ctx, id)
		if err != nil {
			return err
		}
		if !indexed.IsZero() {
			result.LastIndexedAt = indexed.UTC().Format(isoMillis)
		}
	}
	writeJSON(w, 200, result)
	return nil
}

func toImdbDetails(title tmdbTitle) *imdbDetailsDTO {
	details := &imdbDetailsDTO{Kind: title.Kind, Title: strings.TrimSpace(title.Title)}
	if title.FirstYear.Valid && title.FirstYear.Int64 > 0 {
		details.Year = title.FirstYear.Int64
	}
	if title.RuntimeMinutes > 0 {
		details.RuntimeMinutes = title.RuntimeMinutes
	}
	return details
}

func torrentsDTO(rows []indexedTorrent) []torrentDTO {
	out := make([]torrentDTO, 0, len(rows))
	for _, row := range rows {
		out = append(out, toDTO(row))
	}
	return out
}
