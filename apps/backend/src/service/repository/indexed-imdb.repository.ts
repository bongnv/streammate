import { Collection, Db } from "mongodb";
import { IndexedImdb } from "../../model/indexed-imdb";
import { IImdbRepository } from "./types";

/**
 * MongoDB implementation of IImdbRepository.
 */
export class IndexedImdbRepository implements IImdbRepository {
    private collectionPromise: Promise<Collection<IndexedImdb>>;

    constructor(dbPromise: Promise<Db>) {
        this.collectionPromise = this.initializeCollection(dbPromise);
    }

    private async initializeCollection(
        dbPromise: Promise<Db>,
    ): Promise<Collection<IndexedImdb>> {
        const db = await dbPromise;
        return db.collection<IndexedImdb>("IndexedImdb");
    }

    private async getCollection(): Promise<Collection<IndexedImdb>> {
        return await this.collectionPromise;
    }

    async getLastIndexedAt(indexKey: string): Promise<Date | undefined> {
        console.debug(`Repository: Getting last indexed time for ${indexKey}`);
        const collection = await this.getCollection();
        const record = await collection.findOne({ _id: indexKey });
        return record?.lastIndexedAt;
    }

    async markIndexed(indexKey: string): Promise<void> {
        console.debug(`Repository: Marking ${indexKey} as indexed`);
        const collection = await this.getCollection();
        await collection.updateOne(
            { _id: indexKey },
            {
                $set: {
                    lastIndexedAt: new Date(),
                },
            },
            { upsert: true },
        );
    }
}
