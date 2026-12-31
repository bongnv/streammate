package main

import "database/sql"

// SQLite requires a table rebuild to change the old boolean CHECK constraints.
// Keep file IDs (used in playback links) and the autoincrement high water mark.
func initTorrentFiles(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var legacy bool
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('torrent_file') WHERE name='lookup_pending')`).Scan(&legacy); err != nil {
		return err
	}
	if legacy {
		if _, err = tx.Exec(`ALTER TABLE torrent_file RENAME TO old_torrent_file`); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(`
		CREATE TABLE IF NOT EXISTS torrent_file (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			hash TEXT NOT NULL REFERENCES indexed_torrent(hash) ON DELETE CASCADE,
			path TEXT NOT NULL,
			size INTEGER NOT NULL CHECK (size > 0),
			imdb_id INTEGER CHECK (imdb_id > 0),
			lookup_state INTEGER NOT NULL DEFAULT 0 CHECK (lookup_state IN (0,1,2)),
			season INTEGER CHECK (season IS NULL OR (typeof(season) = 'integer' AND season >= 0)),
			episode INTEGER CHECK (episode IS NULL OR (typeof(episode) = 'integer' AND episode >= 0)),
			CHECK ((season IS NULL) = (episode IS NULL)),
			CHECK (season IS NULL OR imdb_id IS NOT NULL),
			CHECK (lookup_state != 1 OR imdb_id IS NULL),
			CHECK (lookup_state != 2 OR (imdb_id IS NOT NULL AND season IS NULL)),
			UNIQUE (hash, path, size)
		);
	`); err != nil {
		return err
	}
	if legacy {
		if _, err = tx.Exec(`
			INSERT INTO torrent_file(id,hash,path,size,imdb_id,lookup_state,season,episode)
				SELECT id,hash,path,size,imdb_id,lookup_pending,season,episode FROM old_torrent_file;
			UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='old_torrent_file'),0))
				WHERE name='torrent_file';
			DROP TABLE old_torrent_file;
		`); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(`
		CREATE INDEX IF NOT EXISTS idx_torrent_file_imdb ON torrent_file(imdb_id, hash);
		CREATE INDEX IF NOT EXISTS idx_torrent_file_pending ON torrent_file(hash) WHERE lookup_state=1;
		CREATE INDEX IF NOT EXISTS idx_torrent_file_fallback ON torrent_file(hash) WHERE lookup_state=2;
	`); err != nil {
		return err
	}
	return tx.Commit()
}
