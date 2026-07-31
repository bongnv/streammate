import { IndexedTorrent } from "../../model/indexed-torrent";

/**
 * A backend-neutral batch upsert operation for a single torrent record.
 * Semantics: insert if not present, update mutable fields if present.
 * Immutable fields (size, name, imdbId) are only written on insert.
 */
export type TorrentUpsertOperation = {
    hash: string;
    mutableFields: {
        seeders: number;
        updatedAt: Date;
        lastCachedAt?: Date;
    };
    insertFields: {
        size: number;
        name: string;
        imdbId: number;
    };
};

/**
 * Repository interface for indexed torrent records.
 * Implementations must be backend agnostic.
 */
export interface ITorrentRepository {
    findByHash(hash: string): Promise<IndexedTorrent | null>;
    findByImdbId(imdbId: number): Promise<IndexedTorrent[]>;
    findByHashes(hashes: string[]): Promise<IndexedTorrent[]>;
    upsert(torrent: IndexedTorrent): Promise<void>;
    markLastCachedAt(hashes: string[], lastCachedAt: Date): Promise<void>;
    bulkWrite(operations: TorrentUpsertOperation[]): Promise<void>;
}

/**
 * Repository interface for IMDB index markers.
 * Tracks when a given index key was last fully indexed.
 */
export interface IImdbRepository {
    getLastIndexedAt(indexKey: string): Promise<Date | undefined>;
    markIndexed(indexKey: string): Promise<void>;
}
