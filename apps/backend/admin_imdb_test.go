package main

import (
	"database/sql"
	"testing"
)

func TestAdminImdbReadsSavedDetailsAndTorrentMatches(t *testing.T) {
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`
		INSERT INTO indexed_torrent (hash, imdb_id, name, size, seeders, updated_at, archived)
		VALUES (?, 1234, 'Saved release', 100, 4, 1700000000000, 1);
		INSERT INTO indexed_imdb VALUES ('1234', 1700000001000), ('12345', 1700000099000);
	`, testHash); err != nil {
		t.Fatal(err)
	}
	if err := store.saveTmdbTitle(t.Context(), tmdbTitle{
		Kind: movie, TmdbID: 45, ImdbCode: "tt0001234", Title: "Saved movie",
		FirstYear: sql.NullInt64{Int64: 2020, Valid: true}, RuntimeMinutes: 108,
	}); err != nil {
		t.Fatal(err)
	}
	// No upstream clients are configured. Even stale or missing metadata must be safe to read.
	handler := (&server{store: store, keys: configSet("secret", false)}).routes()
	const auth = "Bearer secret"
	request(t, handler, "GET", "/api/imdb/tt1234", "", "", 401)
	request(t, handler, "GET", "/api/imdb/invalid", auth, "", 400)
	got := decode[imdbLookupDTO](t, request(t, handler, "GET", "/api/imdb/tt1234", auth, "", 200))
	if got.ImdbCode != "tt0001234" || got.LastIndexedAt != "2023-11-14T22:13:21.000Z" ||
		got.Details == nil || *got.Details != (imdbDetailsDTO{Kind: movie, Title: "Saved movie", Year: 2020, RuntimeMinutes: 108}) {
		t.Fatalf("IMDb summary = %+v, details = %+v", got, got.Details)
	}
	if len(got.Torrents) != 1 || got.Torrents[0].Hash != testHash || !got.Torrents[0].Archived {
		t.Fatalf("IMDb matches = %+v", got.Torrents)
	}
}

func TestAdminImdbHandlesPartialAndMissingData(t *testing.T) {
	store := testStore(t, ":memory:")
	if _, err := store.db.Exec(`INSERT INTO indexed_imdb VALUES
		('42:1', 1700000001000), ('42:1:2', 1700000002000), ('420:1', 1700000099000)`); err != nil {
		t.Fatal(err)
	}
	if err := store.saveTmdbTitle(t.Context(), tmdbTitle{
		Kind: series, TmdbID: 8, ImdbCode: "tt0000042", Title: "Saved series",
	}); err != nil {
		t.Fatal(err)
	}
	handler := (&server{store: store, keys: configSet("secret", false)}).routes()
	const auth = "Bearer secret"
	partial := decode[imdbLookupDTO](t, request(t, handler, "GET", "/api/imdb/tt0000042", auth, "", 200))
	if partial.Details == nil || *partial.Details != (imdbDetailsDTO{Kind: series, Title: "Saved series"}) ||
		partial.LastIndexedAt != "2023-11-14T22:13:22.000Z" || partial.Torrents == nil || len(partial.Torrents) != 0 {
		t.Fatalf("partial summary = %+v, details = %+v", partial, partial.Details)
	}
	for _, code := range []string{"tt0000099", "0"} {
		got := decode[imdbLookupDTO](t, request(t, handler, "GET", "/api/imdb/"+code, auth, "", 200))
		if got.ImdbCode != code || got.Details != nil || got.LastIndexedAt != "" || got.Torrents == nil || len(got.Torrents) != 0 {
			t.Fatalf("empty lookup for %s = %+v", code, got)
		}
	}
}
