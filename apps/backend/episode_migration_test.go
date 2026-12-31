package main

import (
	"path/filepath"
	"testing"
)

func TestNumberedEpisodeMigration(t *testing.T) {
	ctx := t.Context()
	db := filepath.Join(t.TempDir(), "series.db")
	store := testStore(t, db)
	_, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at,last_checked_at,last_cached_at,archived) VALUES
			('single',1234,'Chernobyl',1000000000,1,1,9,8,0),
			('pack',2345,'Show.S03',1000000000,1,1,9,8,0),
			('unknown',3456,'Unknown',1000000000,1,1,9,8,0),
			('movie',4567,'Movie Collection',1000000000,1,1,9,8,0),
			('archived',1234,'Chernobyl',1000000000,1,1,9,8,1);
		INSERT INTO tmdb_title(kind,tmdb_id,imdb_code,has_release_data,checked_at) VALUES
			('series',1,'tt0001234',0,1), ('movie',2,'tt0004567',0,1);
		INSERT INTO torrent_file(hash,path,size) SELECT hash,'1. Pilot.mkv',200000000 FROM indexed_torrent;
		INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode) VALUES
			('pack','02. Already corrected.mkv',200000000,2345,3,9),
			('unknown','03. Different parent.mkv',200000000,9999,1,3);
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES
			('single','02. Pending.mkv',200000000,1), ('single','03. Small.mkv',10,0),
			('single','04. Bonus.mkv',200000000,0), ('single','S01E05E06.mkv',200000000,0);
		CREATE TRIGGER fail_episode BEFORE UPDATE ON torrent_file BEGIN SELECT RAISE(ABORT,'failed'); END;`)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.detectNumberedEpisodes(ctx); err == nil {
		t.Fatal("expected failed migration")
	}
	var markers int
	if err := store.db.QueryRow(`SELECT count(*) FROM streammate_migration`).Scan(&markers); err != nil || markers != 0 {
		t.Fatal(markers, err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER fail_episode`); err != nil {
		t.Fatal(err)
	}
	if err := store.detectNumberedEpisodes(ctx); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		hash   string
		id     int64
		season int
	}{
		{"single", 1234, 1}, {"pack", 2345, 3}, {"unknown", 0, 0}, {"movie", 0, 0}, {"archived", 0, 0},
	} {
		files, err := readFiles(ctx, store.db, tc.hash)
		if err != nil || len(files) == 0 {
			t.Fatal(files, err)
		}
		first := files[0]
		if first.ImdbID != tc.id || tc.id != 0 && !first.matches(media{Kind: series, ImdbID: tc.id, Season: tc.season, Episode: 1}) {
			t.Errorf("%s: %+v", tc.hash, first)
		}
		if tc.hash == "pack" && !files[1].matches(media{Kind: series, ImdbID: 2345, Season: 3, Episode: 9}) {
			t.Fatal("lost correction")
		}
		if tc.hash == "single" && (!files[1].pending() || files[2].ImdbID != 0 || files[3].ImdbID != 0 || files[4].ImdbID != 0) {
			t.Fatal(files)
		}
		row, err := store.findTorrent(ctx, tc.hash)
		if err != nil || row.LastCheckedAt.Int64 != 9 || row.LastCachedAt.Int64 != 8 {
			t.Fatal(row, err)
		}
	}
	if _, err := store.db.Exec(`UPDATE torrent_file SET imdb_id=NULL,season=NULL,episode=NULL WHERE hash='single' AND episode=1`); err != nil {
		t.Fatal(err)
	}
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, db)
	if err := store.detectNumberedEpisodes(ctx); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, "single")
	if err != nil || files[0].ImdbID != 0 {
		t.Fatal("migration repeated", files, err)
	}
}
