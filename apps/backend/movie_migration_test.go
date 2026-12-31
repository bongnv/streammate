package main

import (
	"path/filepath"
	"testing"
)

func TestMoviePackRetryOnce(t *testing.T) {
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "packs.db")
	store := testStore(t, file)
	_, err := store.db.Exec(`
		INSERT INTO streammate_migration VALUES ('clear_archives_for_movie_packs');
		INSERT INTO indexed_torrent(hash, imdb_id, name, size, seeders, updated_at, archived) VALUES
			('pack', 1234, 'Hobbit', 4000000000, 1, 1, 0),
			('partial', 2345, 'Partial', 4000000000, 1, 1, 0),
			('archive', 3456, 'Archived', 4000000000, 1, 1, 1),
			('series', 4567, 'Series', 4000000000, 1, 1, 0),
			('episodes', 5678, 'Episodes', 4000000000, 1, 1, 0),
			('editions', 6789, 'Editions', 4000000000, 1, 1, 0);
		INSERT INTO tmdb_title(kind,tmdb_id,imdb_code,has_release_data,checked_at)
			VALUES ('series',1,'tt0004567',0,1);
		INSERT INTO torrent_file(hash,path,size) SELECT hash,'1. The Hobbit An Unexpected Journey (2012).mkv',1000000000 FROM indexed_torrent;
		INSERT INTO torrent_file(hash,path,size) SELECT hash,'2. The Hobbit The Desolation of Smaug (2013).mkv',1000000000 FROM indexed_torrent WHERE hash!='editions';
		INSERT INTO torrent_file(hash,path,size) VALUES
			('editions','1. The Hobbit An Unexpected Journey (2012).1080p.mkv',1200000000),
			('pack','Extras/Interview (2012).mkv',200000000), ('pack','Small (2014).mkv',1024),
			('pack','Unknown.mkv',200000000);
		INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode) VALUES ('episodes','Special.mkv',200000000,5678,1,1);
		UPDATE torrent_file SET imdb_id=9999 WHERE hash='partial' AND path LIKE '1.%';
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES ('pack','3. The Hobbit The Battle of the Five Armies (2014).mkv',1000000000,1);
	`)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	for hash, expected := range map[string]string{"pack": "pp--pp", "partial": "mp", "archive": "--", "series": "--", "episodes": "--m", "editions": "--"} {
		files, err := readFiles(ctx, store.db, hash)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		for _, f := range files {
			switch {
			case f.pending():
				got += "p"
			case f.ImdbID != 0:
				got += "m"
			default:
				got += "-"
			}
		}
		if got != expected {
			t.Errorf("%s: got %q want %q", hash, got, expected)
		}
	}
	if _, err := store.db.Exec(`UPDATE torrent_file SET lookup_state=0`); err != nil {
		t.Fatal(err)
	}
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, file)
	if err := store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	var pending, markers, assigned int
	err = store.db.QueryRow(`SELECT sum(lookup_state=1), (SELECT count(*) FROM streammate_migration), count(*) FILTER (WHERE imdb_id=9999) FROM torrent_file`).Scan(&pending, &markers, &assigned)
	if err != nil || pending != 0 || markers != 2 || assigned != 1 {
		t.Fatalf("pending=%d markers=%d assigned=%d err=%v", pending, markers, assigned, err)
	}
}

func TestMoviePackRetryRollback(t *testing.T) {
	ctx := t.Context()
	store := seedStreamStore(t, []candidate{{torrent: torrent{Hash: testHash}}})
	_, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size) VALUES (?, 'One.2001.mkv',200000000), (?, 'Two.2002.mkv',200000000);
	CREATE TRIGGER fail_second BEFORE UPDATE ON torrent_file WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'failed'); END;`, testHash, testHash)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.retryMoviePacks(ctx); err == nil {
		t.Fatal("expected failure")
	}
	var pending, markers int
	if err := store.db.QueryRow(`SELECT sum(lookup_state=1), (SELECT count(*) FROM streammate_migration) FROM torrent_file`).Scan(&pending, &markers); err != nil || pending != 0 || markers != 0 {
		t.Fatalf("pending=%d markers=%d err=%v", pending, markers, err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER fail_second`); err != nil {
		t.Fatal(err)
	}
	if err := store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.db.QueryRow(`SELECT sum(lookup_state=1) FROM torrent_file`).Scan(&pending); err != nil || pending != 2 {
		t.Fatalf("pending=%d err=%v", pending, err)
	}
}

func TestUpgradeLegacyMoviePacks(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "upgrade.db")
	old := testStore(t, path)
	_, err := old.db.Exec(`
		DROP TABLE torrent_file;
		CREATE TABLE torrent_file (
			id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL REFERENCES indexed_torrent(hash) ON DELETE CASCADE,
			path TEXT NOT NULL, size INTEGER NOT NULL, imdb_id INTEGER, season INTEGER, episode INTEGER,
			lookup_pending INTEGER NOT NULL DEFAULT 0 CHECK(lookup_pending IN (0,1)),
			CHECK(lookup_pending=0 OR imdb_id IS NULL), UNIQUE(hash,path,size));
		CREATE INDEX idx_torrent_file_pending ON torrent_file(hash) WHERE lookup_pending=1;
		INSERT INTO streammate_migration VALUES ('retry_movie_packs_first_tmdb_result');
		INSERT INTO indexed_torrent (hash,imdb_id,name,size,seeders,updated_at,last_checked_at,last_cached_at)
			VALUES ('pack',1234,'Collection',4000000000,1,1,99,88),('show',4321,'Series',1000000000,1,1,1,1);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,lookup_pending,season,episode) VALUES
			(10,'pack','Assigned.mkv',200000000,1234,0,NULL,NULL),
			(11,'pack','Waiting.2001.mkv',200000000,NULL,1,NULL,NULL),
			(12,'pack','Alien (1979)/Alien.mkv',200000000,NULL,0,NULL,NULL),
			(13,'pack','Dune.mkv',200000000,NULL,0,NULL,NULL),
			(14,'pack','01.mkv',200000000,NULL,0,NULL,NULL),
			(15,'show','Pilot.mkv',200000000,4321,0,1,2),
			(99,'pack','Removed.mkv',200000000,NULL,0,NULL,NULL);
		DELETE FROM torrent_file WHERE id=99;`)
	if err != nil {
		t.Fatal(err)
	}
	if err = old.db.Close(); err != nil {
		t.Fatal(err)
	}
	store := testStore(t, path)
	var indexes int
	if err = store.db.QueryRow(`SELECT count(*) FROM pragma_index_list('torrent_file')
  WHERE name IN ('idx_torrent_file_pending','idx_torrent_file_fallback','idx_torrent_file_imdb')`).Scan(&indexes); err != nil || indexes != 3 {
		t.Fatalf("upgrade indexes: got %d, err %v", indexes, err)
	}
	if err = store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, "pack")
	if err != nil || len(files) != 5 || files[0].ID != 10 || files[0].Lookup != lookupNone || files[0].ImdbID != 1234 ||
		!files[1].pending() || !files[2].pending() || !files[3].pending() ||
		files[4].Lookup != lookupReview || files[4].ImdbID != 0 {
		t.Fatal(files, err)
	}
	episodes, err := readFiles(ctx, store.db, "show")
	if err != nil || len(episodes) != 1 || episodes[0].ID != 15 || !episodes[0].matches(media{Kind: series, ImdbID: 4321, Season: 1, Episode: 2}) {
		t.Fatal(episodes, err)
	}
	row, err := store.findTorrent(ctx, "pack")
	if err != nil || row.LastCheckedAt.Int64 != 99 || row.LastCachedAt.Int64 != 88 {
		t.Fatal(row, err)
	}
	result, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size) VALUES ('pack','New.mkv',200000000)`)
	if err != nil {
		t.Fatal(err)
	}
	if id, err := result.LastInsertId(); err != nil || id != 100 {
		t.Fatal(id, err)
	}
	if _, err = store.db.Exec(`UPDATE torrent_file SET lookup_state=2 WHERE id=15`); err == nil {
		t.Error("allowed an assigned episode to be flagged for review")
	}
}

func TestEpisodeLikeMoviePackUpgrade(t *testing.T) {
	ctx := t.Context()
	store := testStore(t, ":memory:")
	_, err := store.db.Exec(`
		INSERT INTO streammate_migration VALUES ('retry_movie_packs_optional_year');
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at,archived) VALUES
			('mixed',1234,'Mixed',4000000000,1,1,0), ('suspect',2345,'Suspected',4000000000,1,1,0),
			('series',3456,'Series',4000000000,1,1,0), ('archive',4567,'Archived',4000000000,1,1,1),
			('other',5678,'Unrelated',4000000000,1,1,0), ('episodes',6789,'Episodes',4000000000,1,1,0);
		INSERT INTO tmdb_title(kind,tmdb_id,imdb_code,has_release_data,checked_at) VALUES ('series',1,'tt0003456',0,1);
		INSERT INTO torrent_file(hash,path,size) SELECT hash,'One.2001.mkv',200000000 FROM indexed_torrent;
		INSERT INTO torrent_file(hash,path,size) SELECT hash,'Two.2002.mkv',200000000 FROM indexed_torrent;
		INSERT INTO torrent_file(hash,path,size) SELECT hash,'Movie.S01E02.mkv',200000000 FROM indexed_torrent WHERE hash NOT IN ('other','suspect');
		INSERT INTO torrent_file(hash,path,size) VALUES ('suspect','Movie.2024.01.mkv',200000000), ('other','Extras/Scene.E02.mkv',200000000);
		INSERT INTO torrent_file(hash,path,size,imdb_id,season,episode) VALUES ('episodes','Pilot.mkv',200000000,6789,1,1);
		INSERT INTO torrent_file(hash,path,size,imdb_id) VALUES ('mixed','Edited.E03.mkv',200000000,9999);
		INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES ('mixed','Waiting.2003.mkv',200000000,1);`)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	for _, hash := range []string{"mixed", "suspect"} {
		files, err := readFiles(ctx, store.db, hash)
		if err != nil || len(files) < 3 || !files[0].pending() || !files[1].pending() || files[2].Lookup != lookupReview || files[2].ImdbID != 0 {
			t.Fatalf("%s: %+v %v", hash, files, err)
		}
		if hash == "mixed" && (len(files) != 5 || files[3].ImdbID != 9999 || files[3].Lookup != lookupNone || !files[4].pending()) {
			t.Fatal(files)
		}
	}
	var changed int
	if err = store.db.QueryRow(`SELECT count(*) FROM torrent_file
		WHERE hash NOT IN ('mixed','suspect') AND (lookup_state!=0 OR (season IS NULL AND imdb_id IS NOT NULL))`).Scan(&changed); err != nil || changed != 0 {
		t.Fatal(changed, err)
	}
	if _, err = store.db.Exec(`UPDATE torrent_file SET lookup_state=0,imdb_id=NULL WHERE hash='mixed' AND lookup_state=2`); err != nil {
		t.Fatal(err)
	}
	if err = store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, "mixed")
	if err != nil || files[2].Lookup != lookupNone || files[2].ImdbID != 0 {
		t.Fatal("migration repeated", files, err)
	}
}

func TestClearUnconfirmedMovieAssignmentsOnce(t *testing.T) {
	ctx := t.Context()
	dbPath := filepath.Join(t.TempDir(), "existing.db")
	store := testStore(t, dbPath)
	// Use the old CHECK so this test exercises an actual schema upgrade.
	_, err := store.db.Exec(`
		DROP TABLE torrent_file;
		CREATE TABLE torrent_file (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			hash TEXT NOT NULL REFERENCES indexed_torrent(hash) ON DELETE CASCADE,
			path TEXT NOT NULL, size INTEGER NOT NULL, imdb_id INTEGER,
			lookup_state INTEGER NOT NULL DEFAULT 0, season INTEGER, episode INTEGER,
			CHECK (lookup_state != 2 OR (imdb_id IS NOT NULL AND season IS NULL)),
			UNIQUE(hash,path,size)
		);
		INSERT INTO streammate_migration VALUES ('retry_movie_packs_episode_markers');
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at,archived,last_cached_at,last_checked_at) VALUES
			('pack',1234,'Pack',1000000000,1,1,0,9,10), ('archive',9876,'Archive',1000000000,1,1,1,9,10);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,lookup_state,season,episode) VALUES
			(7,'pack','Unconfirmed.mkv',200000000,1234,2,NULL,NULL),
			(8,'pack','Confirmed.mkv',200000000,1234,0,NULL,NULL),
			(9,'pack','Matched.mkv',200000000,4321,0,NULL,NULL),
			(10,'pack','Pending.mkv',200000000,NULL,1,NULL,NULL),
			(11,'pack','Episode.mkv',200000000,2468,0,2,3),
			(12,'archive','Unconfirmed.mkv',200000000,9876,2,NULL,NULL);
		UPDATE sqlite_sequence SET seq=100 WHERE name='torrent_file';
	`)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.clearUnconfirmedMovieAssignments(ctx); err != nil {
		t.Fatal(err)
	}
	files, err := readFiles(ctx, store.db, "pack")
	if err != nil || len(files) != 5 || files[0].ID != 7 || files[0].Lookup != lookupReview || files[0].ImdbID != 0 ||
		files[1].ImdbID != 1234 || files[2].ImdbID != 4321 || !files[3].pending() ||
		!files[4].matches(media{Kind: series, ImdbID: 2468, Season: 2, Episode: 3}) {
		t.Fatal(files, err)
	}
	archived, err := readFiles(ctx, store.db, "archive")
	if err != nil || len(archived) != 1 || archived[0].ImdbID != 0 || archived[0].Lookup != lookupReview {
		t.Fatal(archived, err)
	}
	row, err := store.findTorrent(ctx, "pack")
	if err != nil || row.ImdbID != 1234 || row.LastCachedAt.Int64 != 9 || row.LastCheckedAt.Int64 != 10 {
		t.Fatal(row, err)
	}
	if err := store.editFiles(ctx, "pack", fileEdit{ids: []int64{7}, parent: true}); err != nil {
		t.Fatal(err)
	}
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, dbPath)
	// If this ran again, attempting to rebuild with the conflicting table would fail.
	if _, err := store.db.Exec(`CREATE TABLE old_torrent_file (unused INTEGER)`); err != nil {
		t.Fatal(err)
	}
	if err := store.clearUnconfirmedMovieAssignments(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := store.playbackFile(ctx, "pack", 7, media{Kind: movie, ImdbID: 1234}); err != nil {
		t.Fatal(err)
	}
	added, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES ('pack','New.mkv',200000000,2)`)
	if err != nil {
		t.Fatal(err)
	}
	if id, err := added.LastInsertId(); err != nil || id != 101 {
		t.Fatal(id, err)
	}
	if _, err := store.db.Exec(`UPDATE torrent_file SET imdb_id=1234 WHERE id=101`); err == nil {
		t.Fatal("allowed a review file to have an IMDb assignment")
	}
}
