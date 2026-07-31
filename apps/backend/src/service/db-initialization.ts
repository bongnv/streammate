import path from "path";
import fs from "fs";
import Database from "better-sqlite3";
import { ITorrentRepository, IImdbRepository } from "./repository/types";
import { SqliteTorrentRepository } from "./repository/sqlite-torrent.repository";
import { SqliteImdbRepository } from "./repository/sqlite-imdb.repository";

export type StorageBootstrap = {
    torrentRepository: ITorrentRepository;
    imdbRepository: IImdbRepository;
};

/**
 * Parse DB_CONN_STRING and construct SQLite repository implementations.
 *
 * Supported scheme:
 *   sqlite:<path>          e.g. sqlite:./data/streammate.db
 *
 * Fails fast with a clear error when DB_CONN_STRING is absent or uses an
 * unsupported scheme.
 */
export function bootstrapStorage(
    dbConnString: string | undefined,
): StorageBootstrap {
    if (!dbConnString || dbConnString.trim() === "") {
        throw new Error(
            "DB_CONN_STRING is required. " +
                "Set it to a SQLite path (sqlite:./data/streammate.db).",
        );
    }

    const connStr = dbConnString.trim();

    if (connStr.startsWith("sqlite:")) {
        return bootstrapSqlite(connStr.slice("sqlite:".length));
    }

    throw new Error(
        `Unsupported DB_CONN_STRING scheme: "${connStr.split(":")[0]}". ` +
            'Use "sqlite:<path>".',
    );
}

function bootstrapSqlite(filePath: string): StorageBootstrap {
    if (!filePath) {
        throw new Error(
            'Invalid sqlite DB_CONN_STRING: path is empty. Use "sqlite:./data/streammate.db".',
        );
    }

    // Ensure the directory exists before opening the database file.
    const dir = path.dirname(filePath);
    if (dir && dir !== ".") {
        fs.mkdirSync(dir, { recursive: true });
    }

    const db = new Database(filePath);

    // Enable WAL mode for better concurrent read performance.
    db.pragma("journal_mode = WAL");

    console.debug(`Storage: SQLite at ${filePath}`);
    return {
        torrentRepository: new SqliteTorrentRepository(db),
        imdbRepository: new SqliteImdbRepository(db),
    };
}
