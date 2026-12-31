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
		INSERT INTO torrent_file(hash,path,size,lookup_pending) VALUES ('pack','3. The Hobbit The Battle of the Five Armies (2014).mkv',1000000000,1);
	`)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	for hash, expected := range map[string]string{"pack": "pp---p", "partial": "mp", "archive": "--", "series": "--", "episodes": "--m", "editions": "--"} {
		files, err := readFiles(ctx, store.db, hash)
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		for _, f := range files {
			switch {
			case f.Pending:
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
	if _, err := store.db.Exec(`UPDATE torrent_file SET lookup_pending=0`); err != nil {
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
	err = store.db.QueryRow(`SELECT sum(lookup_pending), (SELECT count(*) FROM streammate_migration), count(*) FILTER (WHERE imdb_id=9999) FROM torrent_file`).Scan(&pending, &markers, &assigned)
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
	if err := store.db.QueryRow(`SELECT sum(lookup_pending), (SELECT count(*) FROM streammate_migration) FROM torrent_file`).Scan(&pending, &markers); err != nil || pending != 0 || markers != 0 {
		t.Fatalf("pending=%d markers=%d err=%v", pending, markers, err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER fail_second`); err != nil {
		t.Fatal(err)
	}
	if err := store.retryMoviePacks(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.db.QueryRow(`SELECT sum(lookup_pending) FROM torrent_file`).Scan(&pending); err != nil || pending != 2 {
		t.Fatalf("pending=%d err=%v", pending, err)
	}
}
