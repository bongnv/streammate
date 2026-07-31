import type { Database } from "better-sqlite3";
import { IImdbRepository } from "./types";

/**
 * SQLite implementation of IImdbRepository.
 * Tracks when a given index key was last fully indexed.
 */
export class SqliteImdbRepository implements IImdbRepository {
    constructor(private readonly db: Database) {
        this.initializeSchema();
    }

    private initializeSchema(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS indexed_imdb (
                index_key       TEXT PRIMARY KEY,
                last_indexed_at INTEGER NOT NULL
            );
        `);
    }

    async getLastIndexedAt(indexKey: string): Promise<Date | undefined> {
        console.debug(`Repository: Getting last indexed time for ${indexKey}`);
        const row = this.db
            .prepare(
                `SELECT last_indexed_at FROM indexed_imdb WHERE index_key = ?`,
            )
            .get(indexKey) as { last_indexed_at: number } | undefined;
        return row ? new Date(row.last_indexed_at) : undefined;
    }

    async markIndexed(indexKey: string): Promise<void> {
        console.debug(`Repository: Marking ${indexKey} as indexed`);
        this.db
            .prepare(
                `INSERT INTO indexed_imdb (index_key, last_indexed_at)
                 VALUES (?, ?)
                 ON CONFLICT(index_key) DO UPDATE SET last_indexed_at = excluded.last_indexed_at`,
            )
            .run(indexKey, Date.now());
    }
}
