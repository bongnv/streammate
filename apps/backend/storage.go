package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

type storage struct{ db *sql.DB }

type indexedTorrent struct {
	torrent
	ImdbID        int64
	Archived      bool
	HasFiles      bool
	FallbackCount int
	UpdatedAt     int64
	LastCachedAt  sql.NullInt64
	// LastCheckedAt is the last time TorBox was asked whether it is cached.
	LastCheckedAt sql.NullInt64
}

func openStorage(connection string) (*storage, error) {
	connection = strings.TrimSpace(connection)
	if connection == "" {
		return nil, errors.New("DB_CONN_STRING is required. Set it to a SQLite path (sqlite:./data/streammate.db)")
	}
	name, ok := strings.CutPrefix(connection, "sqlite:")
	if !ok {
		scheme, _, _ := strings.Cut(connection, ":")
		return nil, fmt.Errorf("unsupported DB_CONN_STRING scheme %q. Use sqlite:<path>", scheme)
	}
	if name == "" {
		return nil, errors.New("invalid sqlite DB_CONN_STRING: path is empty")
	}
	dsn := name
	if name != ":memory:" {
		absolute, err := filepath.Abs(name)
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(absolute), 0755); err != nil {
			return nil, err
		}
		dsn = (&url.URL{Scheme: "file", Path: absolute, RawQuery: "_pragma=busy_timeout%285000%29&_pragma=foreign_keys%281%29"}).String()
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`
		PRAGMA foreign_keys = ON;
		PRAGMA journal_mode = WAL;
		CREATE TABLE IF NOT EXISTS streammate_migration (name TEXT PRIMARY KEY);
		CREATE TABLE IF NOT EXISTS indexed_torrent (
			hash TEXT PRIMARY KEY,
			imdb_id INTEGER NOT NULL,
			name TEXT NOT NULL,
			size INTEGER NOT NULL,
			seeders INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			last_cached_at INTEGER,
			last_checked_at INTEGER,
			archived INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_torrent_imdb_id ON indexed_torrent (imdb_id);
		CREATE TABLE IF NOT EXISTS indexed_imdb (
			index_key TEXT PRIMARY KEY,
			last_indexed_at INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS tmdb_title (
			kind TEXT NOT NULL,
			tmdb_id INTEGER NOT NULL,
			imdb_code TEXT NOT NULL,
			has_release_data INTEGER NOT NULL,
			first_release_at INTEGER,
			home_release_at INTEGER,
			checked_at INTEGER NOT NULL,
			title TEXT NOT NULL DEFAULT '',
			status TEXT NOT NULL DEFAULT '',
			first_year INTEGER,
			last_year INTEGER,
			has_next_episode INTEGER,
			runtime_minutes INTEGER,
			PRIMARY KEY (kind, tmdb_id)
		);
		CREATE INDEX IF NOT EXISTS idx_tmdb_title_imdb ON tmdb_title (kind, imdb_code);
	`)
	if err == nil {
		err = initTorrentFiles(db)
	}
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("initialize SQLite: %w", err)
	}
	return &storage{db}, nil
}

const torrentColumns = "hash, imdb_id, name, size, seeders, updated_at, last_cached_at, last_checked_at, archived"

func (t *indexedTorrent) columns() []any {
	return []any{&t.Hash, &t.ImdbID, &t.Name, &t.Size, &t.Seeds, &t.UpdatedAt, &t.LastCachedAt, &t.LastCheckedAt, &t.Archived}
}

func scanTorrent(row interface{ Scan(...any) error }) (indexedTorrent, error) {
	var t indexedTorrent
	err := row.Scan(t.columns()...)
	return t, err
}

func (s *storage) findTorrent(ctx context.Context, hash string) (indexedTorrent, error) {
	t, err := scanTorrent(s.db.QueryRowContext(ctx, "SELECT "+torrentColumns+" FROM indexed_torrent WHERE hash = ?", hash))
	if errors.Is(err, sql.ErrNoRows) {
		return t, problem(404, "Torrent not found")
	}
	return t, err
}

// The original title can discover the inventory. Other titles need an explicit assignment.
const relatedTitle = `(imdb_id = ?1 OR hash IN (SELECT hash FROM torrent_file WHERE imdb_id = ?1))`

const fallbackCount = `(SELECT count(*) FROM torrent_file WHERE hash=indexed_torrent.hash AND lookup_state=2)`

func (s *storage) reviewTorrents(ctx context.Context) ([]indexedTorrent, error) {
	return s.queryTorrents(ctx, "SELECT "+torrentColumns+", 1, "+fallbackCount+` FROM indexed_torrent
		WHERE hash IN (SELECT hash FROM torrent_file WHERE lookup_state=2) ORDER BY seeders DESC, rowid`)
}

func (s *storage) listTorrents(ctx context.Context, imdbID int64, admin bool) ([]indexedTorrent, error) {
	count, suffix := "0", " AND archived = 0"
	if admin {
		count, suffix = fallbackCount, " ORDER BY seeders DESC, rowid"
	}
	query := "SELECT " + torrentColumns + `, EXISTS (SELECT 1 FROM torrent_file WHERE hash = indexed_torrent.hash), ` + count + ` FROM indexed_torrent WHERE ` + relatedTitle + suffix
	return s.queryTorrents(ctx, query, imdbID)
}

func (s *storage) queryTorrents(ctx context.Context, query string, args ...any) ([]indexedTorrent, error) {
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	torrents := make([]indexedTorrent, 0)
	for rows.Next() {
		var t indexedTorrent
		err := rows.Scan(append(t.columns(), &t.HasFiles, &t.FallbackCount)...)
		if err != nil {
			return nil, err
		}
		torrents = append(torrents, t)
	}
	return torrents, rows.Err()
}

func (s *storage) createTorrent(ctx context.Context, t indexedTorrent) (indexedTorrent, error) {
	return scanTorrent(s.db.QueryRowContext(ctx, `
		INSERT INTO indexed_torrent (`+torrentColumns+`) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)
		ON CONFLICT(hash) DO UPDATE SET
			imdb_id = COALESCE(NULLIF(excluded.imdb_id, 0), indexed_torrent.imdb_id),
			archived = indexed_torrent.archived OR excluded.archived, name = excluded.name,
			size = excluded.size, seeders = excluded.seeders, updated_at = excluded.updated_at
		RETURNING `+torrentColumns, t.Hash, t.ImdbID, t.Name, t.Size, t.Seeds, t.UpdatedAt, t.Archived || t.ImdbID == 0))
}

func (s *storage) updateTorrent(ctx context.Context, t indexedTorrent) (indexedTorrent, error) {
	result, err := scanTorrent(s.db.QueryRowContext(ctx, `
		UPDATE indexed_torrent SET imdb_id = COALESCE(NULLIF(?, 0), imdb_id), archived = archived OR ?,
			name = ?, size = ?, seeders = ?, updated_at = ?
		WHERE hash = ? RETURNING `+torrentColumns, t.ImdbID, t.ImdbID == 0, t.Name, t.Size, t.Seeds, t.UpdatedAt, t.Hash))
	if errors.Is(err, sql.ErrNoRows) {
		return result, problem(404, "Torrent not found")
	}
	return result, err
}

func (s *storage) archiveTorrent(ctx context.Context, hash string) (indexedTorrent, error) {
	t, err := scanTorrent(s.db.QueryRowContext(ctx, `
		UPDATE indexed_torrent SET archived = 1, updated_at = ?
		WHERE hash = ? RETURNING `+torrentColumns, time.Now().UnixMilli(), hash))
	if errors.Is(err, sql.ErrNoRows) {
		return t, problem(404, "Torrent not found")
	}
	return t, err
}

// Restore is the only operation that can clear the archive flag. Require an
// explicit replacement ID only when the original association was lost.
func (s *storage) restoreTorrent(ctx context.Context, hash string, imdbID int64) (indexedTorrent, error) {
	t, err := scanTorrent(s.db.QueryRowContext(ctx, `
		UPDATE indexed_torrent SET archived = 0, imdb_id = COALESCE(NULLIF(imdb_id, 0), ?), updated_at = ?
		WHERE hash = ? AND archived = 1 AND ((imdb_id = 0 AND ? > 0) OR (imdb_id > 0 AND ? = 0))
		RETURNING `+torrentColumns, imdbID, time.Now().UnixMilli(), hash, imdbID, imdbID))
	if !errors.Is(err, sql.ErrNoRows) {
		return t, err
	}
	current, err := s.findTorrent(ctx, hash)
	if err != nil {
		return t, err
	}
	if !current.Archived {
		return t, problem(409, "Torrent is not archived")
	}
	if current.ImdbID == 0 {
		return t, problem(400, "An IMDb code is required to restore this torrent")
	}
	return t, problem(400, "This torrent already has an IMDb code")
}

// A nil check time means no cooldown. Keep the last cache hit and inventory.
// Cache requests also work for hashes that are not indexed yet.
func (s *storage) resetCooldown(ctx context.Context, hash string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE indexed_torrent SET last_checked_at=NULL WHERE hash=?`, hash)
	return err
}

const cacheRecheckInterval = 30 * 24 * time.Hour

type probePriority int

const (
	probeNormal probePriority = iota
	probeRecheck
	probeSkip
)

// A TorBox miss and a missing assignment share one cooldown and priority.
// Use the stored check times even for fresh provider results without history.
func (s *storage) probePriorities(ctx context.Context, target media, hashes []string, now time.Time) (map[string]probePriority, error) {
	season, episode := target.episodePair()
	cutoff := now.Add(-cacheRecheckInterval).UnixMilli()
	priorities := make(map[string]probePriority)
	for batch := range slices.Chunk(hashes, 900) {
		args := []any{target.ImdbID, season, episode}
		for _, hash := range batch {
			args = append(args, hash)
		}
		rows, err := s.db.QueryContext(ctx, `
			SELECT hash, archived, imdb_id = ?1, coalesce(last_checked_at, 0), coalesce(last_cached_at, 0),
				EXISTS (SELECT 1 FROM torrent_file WHERE hash = t.hash),
				EXISTS (SELECT 1 FROM torrent_file f WHERE f.hash = t.hash
					AND f.imdb_id = ?1 AND f.season IS ?2 AND f.episode IS ?3)
			FROM indexed_torrent t WHERE hash IN (?`+strings.Repeat(",?", len(batch)-1)+")", args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var hash string
			var archived, owner, hasFiles, matches bool
			var checked, cached int64
			if err := rows.Scan(&hash, &archived, &owner, &checked, &cached, &hasFiles, &matches); err != nil {
				rows.Close()
				return nil, err
			}
			switch {
			case archived || (!owner && !matches):
				priorities[hash] = probeSkip
			case checked > cached || (hasFiles && !matches):
				if checked <= cutoff {
					priorities[hash] = probeRecheck
				} else {
					priorities[hash] = probeSkip
				}
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return priorities, nil
}

func (s *storage) indexTimestamps(ctx context.Context, keys ...string) (map[string]time.Time, error) {
	stamps := make(map[string]time.Time, len(keys))
	if len(keys) == 0 {
		return stamps, nil
	}
	args := make([]any, len(keys))
	for i, key := range keys {
		args[i] = key
	}
	rows, err := s.db.QueryContext(ctx, `SELECT index_key, last_indexed_at FROM indexed_imdb
		WHERE index_key IN (?`+strings.Repeat(",?", len(keys)-1)+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var ms int64
		if err := rows.Scan(&key, &ms); err != nil {
			return nil, err
		}
		stamps[key] = time.UnixMilli(ms)
	}
	return stamps, rows.Err()
}

// Latest indexing activity for a title includes season and episode searches.
func (s *storage) latestImdbIndex(ctx context.Context, id int64) (time.Time, error) {
	key := strconv.FormatInt(id, 10)
	var ms sql.NullInt64
	// The two bounds select only keys beginning with the exact ID and a colon.
	err := s.db.QueryRowContext(ctx, `SELECT max(last_indexed_at) FROM indexed_imdb
		WHERE index_key = ? OR (index_key >= ? AND index_key < ?)`, key, key+":", key+";").Scan(&ms)
	if err != nil || !ms.Valid || ms.Int64 <= 0 {
		return time.Time{}, err
	}
	return time.UnixMilli(ms.Int64), nil
}

func (s *storage) index(ctx context.Context, key string, imdbID int64, torrents []torrent, now time.Time) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `
		INSERT INTO indexed_torrent (`+torrentColumns+`) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0)
		ON CONFLICT(hash) DO UPDATE SET seeders = excluded.seeders, updated_at = excluded.updated_at
		WHERE indexed_torrent.imdb_id = excluded.imdb_id AND indexed_torrent.archived = 0
		AND indexed_torrent.seeders >= 0 AND indexed_torrent.seeders < excluded.seeders
		AND indexed_torrent.updated_at < ?
	`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	cutoff := now.Add(-90 * 24 * time.Hour).UnixMilli()
	for _, t := range torrents {
		if _, err := stmt.ExecContext(ctx, t.Hash, imdbID, t.Name, t.Size, t.Seeds, now.UnixMilli(), cutoff); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO indexed_imdb (index_key, last_indexed_at) VALUES (?, ?)
		ON CONFLICT(index_key) DO UPDATE SET last_indexed_at = excluded.last_indexed_at
	`, key, now.UnixMilli()); err != nil {
		return err
	}
	return tx.Commit()
}

// markChecked records one TorBox cache check. Every checked hash gets the
// check time, and cached hashes get the same time as their last cached time.
func (s *storage) markChecked(ctx context.Context, checked, cached []string, totals map[string]int64) error {
	if len(checked) == 0 {
		return nil
	}
	now := time.Now().UnixMilli()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, hash := range cached {
		if size := totals[hash]; size > 0 {
			if _, err := tx.ExecContext(ctx, `UPDATE indexed_torrent SET size = ?1 WHERE hash = ?2 AND archived = 0 AND size <> ?1`, size, hash); err != nil {
				return err
			}
		}
	}
	for _, update := range []struct {
		column string
		hashes []string
	}{{"last_checked_at", checked}, {"last_cached_at", cached}} {
		if len(update.hashes) == 0 {
			continue
		}
		args := []any{now}
		for _, hash := range update.hashes {
			args = append(args, strings.ToLower(hash))
		}
		query := "UPDATE indexed_torrent SET " + update.column + " = ? WHERE archived = 0 AND hash IN (?" + strings.Repeat(",?", len(update.hashes)-1) + ")"
		if _, err := tx.ExecContext(ctx, query, args...); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// tmdbTitle maps a TMDB title to its IMDb code and keeps its English title and
// the year it first released or aired. Movies also keep the release dates used
// to hide titles that are not out yet. Series keep their status, last air year,
// and whether an upcoming episode is listed.
// Times are Unix milliseconds.
type tmdbTitle struct {
	Kind           string
	TmdbID         int64
	ImdbCode       string
	Title          string
	HasReleaseData bool
	FirstRelease   sql.NullInt64
	HomeRelease    sql.NullInt64
	Status         string
	FirstYear      sql.NullInt64
	LastYear       sql.NullInt64
	HasNextEpisode sql.NullBool
	RuntimeMinutes int // Movie or typical episode length; zero when unknown.
	CheckedAt      int64
}

const tmdbTitleColumns = `kind, tmdb_id, imdb_code, title, has_release_data, first_release_at, home_release_at,
	status, first_year, last_year, has_next_episode, runtime_minutes, checked_at`

func (s *storage) findTmdbTitle(ctx context.Context, kind string, tmdbID int64) (tmdbTitle, bool, error) {
	return scanTmdbTitle(s.db.QueryRowContext(ctx,
		"SELECT "+tmdbTitleColumns+" FROM tmdb_title WHERE kind = ? AND tmdb_id = ?", kind, tmdbID))
}

// findTmdbTitleByImdb returns the title with an IMDb code. TMDB can list more
// than one title with the same code, so the most recently checked one wins.
func (s *storage) findTmdbTitleByImdb(ctx context.Context, kind, imdbCode string) (tmdbTitle, bool, error) {
	if imdbCode == "" {
		return tmdbTitle{}, false, nil
	}
	return scanTmdbTitle(s.db.QueryRowContext(ctx, "SELECT "+tmdbTitleColumns+
		" FROM tmdb_title WHERE kind = ? AND imdb_code = ? ORDER BY checked_at DESC LIMIT 1", kind, imdbCode))
}

func scanTmdbTitle(row *sql.Row) (tmdbTitle, bool, error) {
	var t tmdbTitle
	var runtime sql.Null[int]
	err := row.Scan(&t.Kind, &t.TmdbID, &t.ImdbCode, &t.Title, &t.HasReleaseData, &t.FirstRelease, &t.HomeRelease,
		&t.Status, &t.FirstYear, &t.LastYear, &t.HasNextEpisode, &runtime, &t.CheckedAt)
	t.RuntimeMinutes = runtime.V
	if errors.Is(err, sql.ErrNoRows) {
		return tmdbTitle{}, false, nil
	}
	return t, err == nil, err
}

func (s *storage) saveTmdbTitle(ctx context.Context, t tmdbTitle) error {
	_, err := s.db.ExecContext(ctx, "INSERT INTO tmdb_title ("+tmdbTitleColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, 0), ?)
		ON CONFLICT(kind, tmdb_id) DO UPDATE SET imdb_code = excluded.imdb_code, title = excluded.title,
			has_release_data = excluded.has_release_data, first_release_at = excluded.first_release_at,
			home_release_at = excluded.home_release_at, status = excluded.status,
			first_year = excluded.first_year, last_year = excluded.last_year,
			has_next_episode = excluded.has_next_episode, checked_at = excluded.checked_at,
			runtime_minutes = COALESCE(excluded.runtime_minutes, tmdb_title.runtime_minutes)
	`, t.Kind, t.TmdbID, t.ImdbCode, t.Title, t.HasReleaseData, t.FirstRelease, t.HomeRelease,
		t.Status, t.FirstYear, t.LastYear, t.HasNextEpisode, t.RuntimeMinutes, t.CheckedAt)
	return err
}

// Details supply an ID and runtime, not a catalog release check. A new row
// keeps its title empty so the first catalog lookup still refreshes it.
func (s *storage) rememberMovieDetails(ctx context.Context, tmdbID int64, imdbCode string, minutes int) error {
	_, err := s.db.ExecContext(ctx, `INSERT INTO tmdb_title
		(kind, tmdb_id, imdb_code, runtime_minutes, has_release_data, checked_at)
		VALUES (?, ?, ?, NULLIF(?, 0), 0, 0)
		ON CONFLICT(kind, tmdb_id) DO UPDATE SET imdb_code = excluded.imdb_code,
			runtime_minutes = COALESCE(excluded.runtime_minutes, tmdb_title.runtime_minutes)
		WHERE tmdb_title.imdb_code != excluded.imdb_code
			OR (excluded.runtime_minutes IS NOT NULL AND tmdb_title.runtime_minutes IS NOT excluded.runtime_minutes)`,
		movie, tmdbID, imdbCode, minutes)
	return err
}

// Let the next catalog lookup refresh the rejected ID, even if it was recently checked.
func (s *storage) clearTmdbMapping(ctx context.Context, title tmdbTitle) error {
	_, err := s.db.ExecContext(ctx, `UPDATE tmdb_title SET imdb_code = '', checked_at = 0
		WHERE kind = ? AND tmdb_id = ? AND imdb_code = ? AND checked_at = ?`,
		title.Kind, title.TmdbID, title.ImdbCode, title.CheckedAt)
	return err
}
