package main

import (
	"path/filepath"
	"testing"
)

func TestReviewedSeriesEpisodeMigration(t *testing.T) {
	ctx := t.Context()
	db := filepath.Join(t.TempDir(), "series-review.db")
	store := testStore(t, db)
	const harryPotter = "Harry.Potter.and.the.Philosophers.Stone.2026.2160p.AMZN.WEB-DL.DV.HDR.H.265-EniaHD/Harry.Potter.and.the.Philosophers.Stone.2026.S01E01.2160p.AMZN.WEB-DL.DV.HDR.H.265-EniaHD.mkv"
	_, err := store.db.Exec(`
		INSERT INTO indexed_torrent(hash,imdb_id,name,size,seeders,updated_at,archived) VALUES
			('series',1234,'Series',1000000000,1,1,0), ('unknown',2345,'Unknown',1000000000,1,1,0),
			('movie',3456,'Movie',1000000000,1,1,0), ('archived',1234,'Archived',1000000000,1,1,1),
			('conflict',4567,'Conflicting metadata',1000000000,1,1,0), ('no-owner',0,'No IMDb code',1000000000,1,1,0);
		INSERT INTO tmdb_title(kind,tmdb_id,imdb_code,has_release_data,checked_at) VALUES
			('series',1,'tt0001234',0,1), ('movie',2,'tt0003456',0,1),
			('series',3,'tt0004567',0,1), ('movie',4,'tt0004567',0,1), ('series',5,'',0,1);
		INSERT INTO torrent_file(id,hash,path,size,lookup_state) VALUES
			(1,'series',?,200000000,2), (2,'series','Show.S00E02.mkv',200000000,2),
			(3,'series','Cleared.S01E03.mkv',200000000,0), (4,'series','Pending.S01E04.mkv',200000000,1),
			(5,'series','05. Bare number.mkv',200000000,2), (6,'series','Season 2/E06.mkv',200000000,2),
			(7,'series','Show.S01E07-E08.mkv',200000000,2), (8,'series','Show.S01E08.S02E08.mkv',200000000,2),
			(9,'series','Extras/Show.S01E09.mkv',200000000,2), (10,'series','Show.S01E10.Disc.1.mkv',200000000,2),
			(11,'series','Show.S01E11.nfo',200000000,2), (12,'series','Show.S01E12.mkv',10,2),
			(13,'series','Show.S01E13.mkv',?,2), (14,'no-owner','Show.S01E14.mkv',200000000,2),
			(15,'movie','Show.S01E15.mkv',200000000,2), (16,'archived','Show.S01E16.mkv',200000000,2),
			(17,'conflict','Show.S01E17.mkv',200000000,2),
			(18,'series','Show.S01.S02E03.mkv',200000000,2), (19,'series','Show.S01-S02E03.mkv',200000000,2),
			(21,'unknown','Show.S01E21.mkv',200000000,2);
		INSERT INTO torrent_file(id,hash,path,size,imdb_id,season,episode) VALUES
			(20,'series','Corrected.S01E20.mkv',200000000,9999,3,7);
		CREATE TRIGGER reject_episode_repair BEFORE UPDATE ON torrent_file
		WHEN NEW.id=2 BEGIN SELECT RAISE(ABORT,'cannot assign episode'); END;
	`, harryPotter, int64(maxFileSize)+1)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.assignReviewedSeriesEpisodes(ctx); err == nil {
		t.Fatal("expected migration to fail")
	}
	var markers, assigned int
	if err := store.db.QueryRow(`SELECT (SELECT count(*) FROM streammate_migration),
		(SELECT count(*) FROM torrent_file WHERE id IN (1,2) AND imdb_id IS NOT NULL)`).Scan(&markers, &assigned); err != nil || markers != 0 || assigned != 0 {
		t.Fatalf("failed migration persisted changes: markers=%d, assigned=%d, err=%v", markers, assigned, err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER reject_episode_repair`); err != nil {
		t.Fatal(err)
	}
	if err := store.assignReviewedSeriesEpisodes(ctx); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		id              int64
		season, episode int
	}{{1, 1, 1}, {2, 0, 2}} {
		file, err := store.playbackFile(ctx, "series", tc.id, media{Kind: series, ImdbID: 1234, Season: tc.season, Episode: tc.episode})
		if err != nil || file.Lookup != lookupNone {
			t.Fatalf("file %d didn't become playable: %+v, %v", tc.id, file, err)
		}
	}
	if err := store.db.QueryRow(`SELECT count(*) FROM torrent_file WHERE (id BETWEEN 3 AND 19 OR id=21)
		AND imdb_id IS NULL AND lookup_state=CASE id WHEN 3 THEN 0 WHEN 4 THEN 1 ELSE 2 END`).Scan(&assigned); err != nil || assigned != 18 {
		t.Fatalf("unrelated files changed: count=%d, err=%v", assigned, err)
	}
	if _, err := store.playbackFile(ctx, "series", 20, media{Kind: series, ImdbID: 9999, Season: 3, Episode: 7}); err != nil {
		t.Fatalf("lost existing correction: %v", err)
	}
	if _, err := store.db.Exec(`INSERT INTO torrent_file(hash,path,size,lookup_state) VALUES ('series','Show.S01E22.mkv',200000000,2)`); err != nil {
		t.Fatal(err)
	}
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, db)
	if err := store.assignReviewedSeriesEpisodes(ctx); err != nil {
		t.Fatal(err)
	}
	if err := store.db.QueryRow(`SELECT count(*) FROM torrent_file WHERE path='Show.S01E22.mkv' AND imdb_id IS NULL AND lookup_state=2`).Scan(&assigned); err != nil || assigned != 1 {
		t.Fatalf("migration ran again: count=%d, err=%v", assigned, err)
	}
}
