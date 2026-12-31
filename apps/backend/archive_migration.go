package main

import (
	"database/sql"
	"errors"
	"log"
)

// Temporary migration for the movie pack rollout. Run after legacy archives
// have been flagged, before any workers start reading file assignments.
func migrateArchivedTorrents(db *sql.DB, setting string) error {
	switch setting {
	case "", "false":
		return nil
	case "true":
	default:
		return errors.New("CLEAR_ARCHIVED_TORRENTS_ONCE must be true or false")
	}

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Claim the migration in the same transaction as the deletion so a failed
	// attempt can retry and later restarts never delete newly archived rows.
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS streammate_migration (name TEXT PRIMARY KEY)`); err != nil {
		return err
	}
	result, err := tx.Exec(`INSERT INTO streammate_migration(name) VALUES ('clear_archives_for_movie_packs') ON CONFLICT(name) DO NOTHING`)
	if err != nil {
		return err
	}
	claimed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if claimed == 0 {
		return nil
	}
	result, err = tx.Exec(`DELETE FROM indexed_torrent WHERE archived = 1`)
	if err != nil {
		return err
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	log.Printf("Movie pack migration: removed %d archived torrents from the index", deleted)
	return nil
}
