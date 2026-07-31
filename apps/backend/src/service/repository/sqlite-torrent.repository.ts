import type { Database } from "better-sqlite3";
import { IndexedTorrent } from "../../model/indexed-torrent";
import { ITorrentRepository, TorrentUpsertOperation } from "./types";

const BULK_WRITE_BATCH_SIZE = 100;

/**
 * SQLite implementation of ITorrentRepository.
 * Schema is created on construction via initializeSchema().
 */
export class SqliteTorrentRepository implements ITorrentRepository {
    constructor(private readonly db: Database) {
        this.initializeSchema();
    }

    private initializeSchema(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS indexed_torrent (
                hash        TEXT PRIMARY KEY,
                imdb_id     INTEGER NOT NULL,
                name        TEXT NOT NULL,
                size        INTEGER NOT NULL,
                seeders     INTEGER NOT NULL,
                updated_at  INTEGER NOT NULL,
                last_cached_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS idx_torrent_imdb_id ON indexed_torrent (imdb_id);
        `);
    }

    async findByHash(hash: string): Promise<IndexedTorrent | null> {
        console.debug(`Repository: Finding torrent by hash ${hash}`);
        const row = this.db
            .prepare(
                `SELECT hash, imdb_id, name, size, seeders, updated_at, last_cached_at
                 FROM indexed_torrent WHERE hash = ?`,
            )
            .get(hash.toLowerCase()) as SqliteRow | undefined;
        return row ? rowToTorrent(row) : null;
    }

    async findByImdbId(imdbId: number): Promise<IndexedTorrent[]> {
        console.debug(`Repository: Finding torrents by imdbId ${imdbId}`);
        const rows = this.db
            .prepare(
                `SELECT hash, imdb_id, name, size, seeders, updated_at, last_cached_at
                 FROM indexed_torrent WHERE imdb_id = ?`,
            )
            .all(imdbId) as SqliteRow[];
        return rows.map(rowToTorrent);
    }

    async findByHashes(hashes: string[]): Promise<IndexedTorrent[]> {
        if (hashes.length === 0) {
            return [];
        }
        console.debug(
            `Repository: Finding ${hashes.length} torrents by hashes`,
        );
        const normalized = hashes.map((h) => h.toLowerCase());
        const placeholders = normalized.map(() => "?").join(",");
        const rows = this.db
            .prepare(
                `SELECT hash, imdb_id, name, size, seeders, updated_at, last_cached_at
                 FROM indexed_torrent WHERE hash IN (${placeholders})`,
            )
            .all(...normalized) as SqliteRow[];
        return rows.map(rowToTorrent);
    }

    async upsert(torrent: IndexedTorrent): Promise<void> {
        console.debug(`Repository: Upserting torrent ${torrent._id}`);
        this.db
            .prepare(
                `INSERT INTO indexed_torrent (hash, imdb_id, name, size, seeders, updated_at, last_cached_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(hash) DO UPDATE SET
                     imdb_id = excluded.imdb_id,
                     name = excluded.name,
                     size = excluded.size,
                     seeders = excluded.seeders,
                     updated_at = excluded.updated_at,
                     last_cached_at = COALESCE(excluded.last_cached_at, last_cached_at)`,
            )
            .run(
                torrent._id.toLowerCase(),
                torrent.imdbId,
                torrent.name,
                torrent.size,
                torrent.seeders,
                torrent.updatedAt.getTime(),
                torrent.lastCachedAt ? torrent.lastCachedAt.getTime() : null,
            );
    }

    async markLastCachedAt(
        hashes: string[],
        lastCachedAt: Date,
    ): Promise<void> {
        const normalized = [...new Set(hashes.map((h) => h.toLowerCase()))];
        if (normalized.length === 0) {
            return;
        }
        console.debug(
            `Repository: Marking ${normalized.length} torrents as cached`,
        );
        const placeholders = normalized.map(() => "?").join(",");
        this.db
            .prepare(
                `UPDATE indexed_torrent SET last_cached_at = ?
                 WHERE hash IN (${placeholders})`,
            )
            .run(lastCachedAt.getTime(), ...normalized);
    }

    async bulkWrite(operations: TorrentUpsertOperation[]): Promise<void> {
        console.debug(
            `Repository: Executing ${operations.length} bulk operations`,
        );
        if (operations.length === 0) {
            return;
        }

        const upsertStmt = this.db.prepare(
            `INSERT INTO indexed_torrent (hash, imdb_id, name, size, seeders, updated_at, last_cached_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(hash) DO UPDATE SET
                 seeders = excluded.seeders,
                 updated_at = excluded.updated_at,
                 last_cached_at = COALESCE(excluded.last_cached_at, last_cached_at)`,
        );

        const runBatch = this.db.transaction(
            (batch: TorrentUpsertOperation[]) => {
                for (const op of batch) {
                    upsertStmt.run(
                        op.hash.toLowerCase(),
                        op.insertFields.imdbId,
                        op.insertFields.name,
                        op.insertFields.size,
                        op.mutableFields.seeders,
                        op.mutableFields.updatedAt.getTime(),
                        op.mutableFields.lastCachedAt
                            ? op.mutableFields.lastCachedAt.getTime()
                            : null,
                    );
                }
            },
        );

        for (let i = 0; i < operations.length; i += BULK_WRITE_BATCH_SIZE) {
            const batch = operations.slice(i, i + BULK_WRITE_BATCH_SIZE);
            console.debug(
                `Repository: Executing bulk batch ${i + 1}-${i + batch.length} of ${operations.length}`,
            );
            runBatch(batch);
        }
    }
}

type SqliteRow = {
    hash: string;
    imdb_id: number;
    name: string;
    size: number;
    seeders: number;
    updated_at: number;
    last_cached_at: number | null;
};

function rowToTorrent(row: SqliteRow): IndexedTorrent {
    return {
        _id: row.hash,
        imdbId: row.imdb_id,
        name: row.name,
        size: row.size,
        seeders: row.seeders,
        updatedAt: new Date(row.updated_at),
        ...(row.last_cached_at != null
            ? { lastCachedAt: new Date(row.last_cached_at) }
            : {}),
    };
}
