import { Collection, AnyBulkWriteOperation, Db } from "mongodb";
import { IndexedTorrent } from "../../model/indexed-torrent";

/**
 * Repository for managing indexed torrent data
 * Handles its own initialization with database connection
 */
export class IndexedTorrentRepository {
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
        await collection.updateOne(
            { _id: torrent._id },
            {
                $set: {
                    name: torrent.name,
                    size: torrent.size,
                    seeders: torrent.seeders,
                    imdbId: torrent.imdbId,
                    updatedAt: torrent.updatedAt,
                },
            },
            { upsert: true },
        );
    }

    async bulkWrite(
        operations: AnyBulkWriteOperation<IndexedTorrent>[],
    ): Promise<void> {
        console.debug(
            `Repository: Executing ${operations.length} bulk operations`,
        );
        if (operations.length > 0) {
            const collection = await this.getCollection();
            await collection.bulkWrite(operations);
        }
    }
}
