package main

import (
	"path/filepath"
	"testing"
)

func TestWordedEpisodeMigration(t *testing.T) {
	ctx := t.Context()
	db := filepath.Join(t.TempDir(), "worded-episodes.db")
	store := testStore(t, db)
	const path = "Mind Your Language/Series 2/Episode 01 - All Present If Not Correct.avi"
	_, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at,archived) VALUES
			('series',75537,'Mind Your Language',1000000000,1,1,0), ('unknown',2345,'Unknown',1000000000,1,1,0),
			('sibling',3456,'Other Series',1000000000,1,1,0), ('archived',75537,'Archived',1000000000,1,1,1),
			('conflict',4567,'Conflicting metadata',1000000000,1,1,0);
		INSERT INTO tmdb_title(kind,tmdb_id,imdb_code,has_release_data,checked_at) VALUES
			('series',1,'tt0075537',0,1), ('series',2,'tt0004567',0,1), ('movie',3,'tt0004567',0,1);
		INSERT INTO torrent_file(id,hash,path,size,lookup_state) VALUES
			(1,'series',?,200000000,0), (2,'series','Season 2/Episode 02.avi',200000000,2),
			(3,'sibling','Series 2/E03.mkv',200000000,0), (4,'series','Series 2/E04.mkv',200000000,1),
			(5,'series','Series 2-3/Episode 05.mkv',200000000,0), (6,'series','Episode 06 - Unknown season.avi',200000000,0),
			(7,'series','Series 2/Episode 07 and Episode 08.avi',200000000,0),
			(8,'series','Series 2/Episode 08.mkv',10,0), (9,'series','Series 2/Episode 09.nfo',200000000,0),
			(10,'series','Extras/Series 2/Episode 10.mkv',200000000,0), (11,'series','Season 2/E11.mkv',200000000,0),
			(12,'unknown',?,200000000,0), (13,'archived',?,200000000,0), (14,'conflict',?,200000000,0),
			(17,'series','Season 3/Series 2/Episode 17.avi',200000000,0);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,season,episode) VALUES
			(15,'series','Series 2/Episode 15.mkv',200000000,9999,3,7),
			(16,'sibling','Other Series.S02E02.mkv',200000000,3456,2,2);
		CREATE TRIGGER reject_worded_episode BEFORE UPDATE ON torrent_file
		WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'cannot assign episode'); END;
	`, path, path, path, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.assignWordedEpisodes(ctx); err == nil {
		t.Fatal("expected migration to fail")
	}
	var markers, assigned int
	if err := store.db.QueryRow(`SELECT (SELECT count(*) FROM streammate_migration),
		(SELECT count(*) FROM torrent_file WHERE id<=14 AND imdb_id IS NOT NULL)`).Scan(&markers, &assigned); err != nil || markers != 0 || assigned != 0 {
		t.Fatalf("failed migration persisted changes: markers=%d, assigned=%d, err=%v", markers, assigned, err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER reject_worded_episode`); err != nil {
		t.Fatal(err)
	}
	if err := store.assignWordedEpisodes(ctx); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		hash       string
		id, imdbID int64
		episode    int
	}{{"series", 1, 75537, 1}, {"series", 2, 75537, 2}, {"sibling", 3, 3456, 3}} {
		f, err := store.playbackFile(ctx, tc.hash, tc.id, media{Kind: series, ImdbID: tc.imdbID, Season: 2, Episode: tc.episode})
		if err != nil || f.Lookup != lookupNone {
			t.Fatalf("file %d didn't become playable: %+v, %v", tc.id, f, err)
		}
	}
	if err := store.db.QueryRow(`SELECT count(*) FROM torrent_file WHERE (id BETWEEN 4 AND 14 OR id=17)
		AND imdb_id IS NULL AND lookup_state=CASE id WHEN 4 THEN 1 ELSE 0 END`).Scan(&assigned); err != nil || assigned != 12 {
		t.Fatalf("unrelated files changed: count=%d, err=%v", assigned, err)
	}
	if _, err := store.playbackFile(ctx, "series", 15, media{Kind: series, ImdbID: 9999, Season: 3, Episode: 7}); err != nil {
		t.Fatalf("lost existing correction: %v", err)
	}
	if _, err := store.db.Exec(`UPDATE torrent_file SET imdb_id=NULL,season=NULL,episode=NULL WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, db)
	if err := store.assignWordedEpisodes(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.db.QueryRow(`SELECT count(*) FROM torrent_file WHERE id=1 AND imdb_id IS NULL`).Scan(&assigned); err != nil || assigned != 1 {
		t.Fatalf("migration ran again: count=%d, err=%v", assigned, err)
	}
}
