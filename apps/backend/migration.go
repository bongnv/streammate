package main

import (
	"context"
	"database/sql"
	"log"
)

// Commit the marker and the data together so a failed startup can retry.
func (s *storage) migrateOnce(ctx context.Context, name string, apply func(context.Context, *sql.Tx) (int, error)) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, `INSERT INTO streammate_migration(name)
		VALUES (?) ON CONFLICT(name) DO NOTHING`, name)
	if err != nil {
		return err
	}
	if claimed, err := result.RowsAffected(); err != nil || claimed == 0 {
		return err
	}

	updated, err := apply(ctx, tx)
	if err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	log.Printf("Migration %s: updated %d files", name, updated)
	return nil
}
