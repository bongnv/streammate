import { Collection, Db } from "mongodb";
import { IndexedTorrent } from "../../model/indexed-torrent";
import { ITorrentRepository, TorrentUpsertOperation } from "./types";

const BULK_WRITE_BATCH_SIZE = 100;
const BULK_WRITE_MAX_ATTEMPTS = 3;
const BULK_WRITE_INITIAL_RETRY_DELAY_MS = 500;
const BULK_WRITE_BACKOFF_FACTOR = 2;

/**
 * MongoDB implementation of ITorrentRepository.
 */
export class IndexedTorrentRepository implements ITorrentRepository {
    private collectionPromise: Promise<Collection<IndexedTorrent>>;

    constructor(dbPromise: Promise<Db>) {
        this.collectionPromise = this.initializeCollection(dbPromise);
    }

    private async initializeCollection(
        dbPromise: Promise<Db>,
    ): Promise<Collection<IndexedTorrent>> {
        const db = await dbPromise;
        return db.collection<IndexedTorrent>("IndexedTorrent");
    }

    private async getCollection(): Promise<Collection<IndexedTorrent>> {
        return await this.collectionPromise;
    }

    async findByHash(hash: string): Promise<IndexedTorrent | null> {
        console.debug(`Repository: Finding torrent by hash ${hash}`);
        const collection = await this.getCollection();
        return await collection.findOne({ _id: hash });
    }

    async findByImdbId(imdbId: number): Promise<IndexedTorrent[]> {
        console.debug(`Repository: Finding torrents by imdbId ${imdbId}`);
        const collection = await this.getCollection();
        return await collection.find({ imdbId: imdbId }).toArray();
    }

    async findByHashes(hashes: string[]): Promise<IndexedTorrent[]> {
        console.debug(
            `Repository: Finding ${hashes.length} torrents by hashes`,
        );
        const collection = await this.getCollection();
        return await collection.find({ _id: { $in: hashes } }).toArray();
    }

    async upsert(torrent: IndexedTorrent): Promise<void> {
        console.debug(`Repository: Upserting torrent ${torrent._id}`);
        const collection = await this.getCollection();
        const $set = {
            name: torrent.name,
            size: torrent.size,
            seeders: torrent.seeders,
            imdbId: torrent.imdbId,
            updatedAt: torrent.updatedAt,
            ...(torrent.lastCachedAt
                ? { lastCachedAt: torrent.lastCachedAt }
                : {}),
        };
        await collection.updateOne(
            { _id: torrent._id },
            { $set },
            { upsert: true },
        );
    }

    async markLastCachedAt(
        hashes: string[],
        lastCachedAt: Date,
    ): Promise<void> {
        const normalizedHashes = [
            ...new Set(hashes.map((hash) => hash.toLowerCase())),
        ];
        if (normalizedHashes.length === 0) {
            return;
        }

        console.debug(
            `Repository: Marking ${normalizedHashes.length} torrents as cached`,
        );
        const collection = await this.getCollection();
        await collection.updateMany(
            { _id: { $in: normalizedHashes } },
            { $set: { lastCachedAt } },
        );
    }

    async bulkWrite(operations: TorrentUpsertOperation[]): Promise<void> {
        console.debug(
            `Repository: Executing ${operations.length} bulk operations`,
        );
        if (operations.length === 0) {
            return;
        }

        const collection = await this.getCollection();
        for (
            let startIndex = 0;
            startIndex < operations.length;
            startIndex += BULK_WRITE_BATCH_SIZE
        ) {
            const batch = operations.slice(
                startIndex,
                startIndex + BULK_WRITE_BATCH_SIZE,
            );
            console.debug(
                `Repository: Executing bulk batch ${startIndex + 1}-${startIndex + batch.length} of ${operations.length}`,
            );
            await this.bulkWriteBatchWithRetry(collection, batch);
        }
    }

    private async bulkWriteBatchWithRetry(
        collection: Collection<IndexedTorrent>,
        batch: TorrentUpsertOperation[],
    ): Promise<void> {
        const mongoOps = batch.map((op) => ({
            updateOne: {
                filter: { _id: op.hash },
                update: {
                    $set: op.mutableFields,
                    $setOnInsert: op.insertFields,
                },
                upsert: true,
            },
        }));

        let retryDelayMs = BULK_WRITE_INITIAL_RETRY_DELAY_MS;

        for (let attempt = 1; attempt <= BULK_WRITE_MAX_ATTEMPTS; attempt++) {
            try {
                await collection.bulkWrite(mongoOps);
                return;
            } catch (error) {
                if (attempt === BULK_WRITE_MAX_ATTEMPTS) {
                    throw error;
                }

                console.warn(
                    `Repository: Bulk batch failed on attempt ${attempt}; retrying in ${retryDelayMs}ms`,
                    error,
                );
                await sleep(retryDelayMs);
                retryDelayMs *= BULK_WRITE_BACKOFF_FACTOR;
            }
        }
    }
}

function sleep(durationMs: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, durationMs));
}
