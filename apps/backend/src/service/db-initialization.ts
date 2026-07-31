import path from "path";
import fs from "fs";
import Database from "better-sqlite3";
import { MongoClient } from "mongodb";
import { ITorrentRepository, IImdbRepository } from "./repository/types";
import { SqliteTorrentRepository } from "./repository/sqlite-torrent.repository";
import { SqliteImdbRepository } from "./repository/sqlite-imdb.repository";
import { IndexedTorrentRepository } from "./repository/indexed-torrent.repository";
import { IndexedImdbRepository } from "./repository/indexed-imdb.repository";

export type StorageBootstrap = {
    torrentRepository: ITorrentRepository;
    imdbRepository: IImdbRepository;
};

/**
 * Parse DB_CONN_STRING and construct the appropriate repository implementations.
 *
 * Supported schemes:
 *   sqlite:<path>          e.g. sqlite:./data/streammate.db
 *   mongodb://...          MongoDB connection string
 *   mongodb+srv://...      MongoDB Atlas connection string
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
                "Set it to a SQLite path (sqlite:./data/streammate.db) " +
                "or a MongoDB connection string (mongodb://...).",
        );
    }

    const connStr = dbConnString.trim();

    if (connStr.startsWith("sqlite:")) {
        return bootstrapSqlite(connStr.slice("sqlite:".length));
    }

    if (
        connStr.startsWith("mongodb://") ||
        connStr.startsWith("mongodb+srv://")
    ) {
        return bootstrapMongo(connStr);
    }

    throw new Error(
        `Unsupported DB_CONN_STRING scheme: "${connStr.split(":")[0]}". ` +
            'Use "sqlite:<path>" or "mongodb[+srv]://...".',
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

function bootstrapMongo(connStr: string): StorageBootstrap {
    // Parse the database name from the connection string path segment.
    // e.g. mongodb://host/mydb?opts  -> "mydb"
    // Falls back to "streammate" when no path segment is present.
    const url = new URL(connStr);
    const dbName = url.pathname.replace(/^\//, "") || "streammate";

    const client = new MongoClient(connStr);
    const dbPromise = client.connect().then(() => {
        console.debug(`Storage: MongoDB at ${url.host}, db=${dbName}`);
        return client.db(dbName);
    });

    return {
        torrentRepository: new IndexedTorrentRepository(dbPromise),
        imdbRepository: new IndexedImdbRepository(dbPromise),
    };
}
