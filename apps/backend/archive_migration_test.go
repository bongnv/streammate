package main

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestArchiveMigrationOnce(t *testing.T) {
	ctx := t.Context()
	file := filepath.Join(t.TempDir(), "index.db")
	store := testStore(t, file)
	active, archived, legacy := testHash, strings.Repeat("b", 40), strings.Repeat("c", 40)
	_, err := store.db.Exec(`INSERT INTO indexed_torrent (hash,imdb_id,name,size,seeders,updated_at,archived) VALUES
  (?,1234,'Active',123,1,1,0), (?,5678,'Archived',456,1,1,1), (?,0,'Legacy',789,1,1,0);
  INSERT INTO indexed_imdb VALUES ('5678',1234);
  INSERT INTO torrent_file(hash,path,size) SELECT hash,'Film.mkv',size FROM indexed_torrent;`, active, archived, legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, file) // The existing startup migration flags the legacy row.
	check := func(want int) {
		t.Helper()
		for _, table := range []string{"indexed_torrent", "torrent_file"} {
			var n int
			if err := store.db.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != want {
				t.Fatalf("%s: count=%d want=%d err=%v", table, n, want, err)
			}
		}
	}
	for _, setting := range []string{"", "false"} {
		if err := migrateArchivedTorrents(store.db, setting); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrateArchivedTorrents(store.db, "yes"); err == nil {
		t.Fatal("invalid setting accepted")
	}
	check(3)
	if err := migrateArchivedTorrents(store.db, "true"); err != nil {
		t.Fatal(err)
	}
	check(1)
	if row, err := store.findTorrent(ctx, active); err != nil || row.Archived || row.ImdbID != 1234 {
		t.Fatal(row, err)
	}
	if stamp, err := store.lastIndexed(ctx, "5678"); err != nil || stamp.UnixMilli() != 1234 {
		t.Fatal(stamp, err)
	}
	if blocked, err := store.excludedHashes(ctx, media{Kind: movie, ImdbID: 1234}, []string{archived, legacy}); err != nil || len(blocked) != 0 {
		t.Fatal(blocked, err)
	}
	if err := store.index(ctx, "5678", 5678, []torrent{{archived, "Rediscovered", 456, 1}}, time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := store.archiveTorrent(ctx, archived); err != nil {
		t.Fatal(err)
	}
	if err := store.db.Close(); err != nil {
		t.Fatal(err)
	}
	store = testStore(t, file)
	if err := migrateArchivedTorrents(store.db, "true"); err != nil {
		t.Fatal(err)
	}
	if row, err := store.findTorrent(ctx, archived); err != nil || !row.Archived {
		t.Fatal("restart removed a new archive", row, err)
	}
}

func TestArchiveMigrationRetriesAfterRollback(t *testing.T) {
	store := testStore(t, ":memory:")
	if _, err := store.createTorrent(t.Context(), indexedTorrent{torrent: torrent{Hash: testHash}, ImdbID: 1234, Archived: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`CREATE TRIGGER prevent_delete BEFORE DELETE ON indexed_torrent BEGIN SELECT RAISE(ABORT,'failed'); END;`); err != nil {
		t.Fatal(err)
	}
	if err := migrateArchivedTorrents(store.db, "true"); err == nil {
		t.Fatal("expected failed migration")
	}
	if _, err := store.findTorrent(t.Context(), testHash); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.Exec(`DROP TRIGGER prevent_delete`); err != nil {
		t.Fatal(err)
	}
	if err := migrateArchivedTorrents(store.db, "true"); err != nil {
		t.Fatal(err)
	}
	if rows, err := store.listTorrents(t.Context(), 1234, true); err != nil || len(rows) != 0 {
		t.Fatal(rows, err)
	}
}
