import { Schema, connect, model } from "mongoose";

import { IndexedImdb } from "../model/indexed-imdb";
import { IndexedTorrent } from "../model/indexed-torrent";
import { EnrichedTorrent } from "../model/enriched-torrent";

export const indexedImdbModel = model<IndexedImdb>(
    "IndexedImdb",
    new Schema<IndexedImdb>(
        {
            _id: { type: Number, required: true },
            lastIndexedAt: { type: Date, required: true, default: Date.now },
        },
        {
            collection: "IndexedImdb",
        },
    ),
);

export const indexedTorrentModel = model<IndexedTorrent>(
    "IndexedTorrent",
    new Schema<IndexedTorrent>(
        {
            _id: { type: String, require: true },
            imdbId: { type: Number, required: true, index: true },
            name: { type: String, required: true },
            seeders: { type: Number, required: true },
            size: { type: Number, required: true },
            updatedAt: { type: Date, required: true, default: Date.now },
        },
        {
            collection: "IndexedTorrent",
        },
    ),
);

export class IndexService {
    private connected: boolean = false;
    private readonly dbConnStr: string;
    private readonly dbName: string;

    constructor({ dbConnStr, dbName }: { dbConnStr: string; dbName: string }) {
        this.dbConnStr = dbConnStr;
        this.dbName = dbName;
    }

    public async getLastIndexedAt(imdbId: number): Promise<Date | undefined> {
        await this.init();
        const indexImdb = await indexedImdbModel.findById(imdbId).exec();
        console.debug(`Fetched last index time for ${imdbId}: ${indexImdb}`);
        return indexImdb?.lastIndexedAt;
    }

    public async getIndexedTorrents(imdbId: number): Promise<IndexedTorrent[]> {
        await this.init();
        console.debug(`Fetching indexed torrents for ${imdbId}`);
        const torrents = await indexedTorrentModel
            .find({
                imdbId: imdbId,
            })
            .exec();
        console.debug(`Found ${torrents.length} from DB`);
        return torrents;
    }

    public indexTorrents(
        torrents: EnrichedTorrent[],
        indexedTorrents: IndexedTorrent[],
    ): void {
        console.debug(
            `Adding ${torrents.length} to the existing of ${indexedTorrents.length} torrents`,
        );
    }

    public async markIndexed(imdbId: number): Promise<void> {
        console.debug(`Mark ${imdbId} as indexed.`);
        await indexedImdbModel.updateOne(
            {
                _id: imdbId,
            },
            {
                lastIndexedAt: new Date(),
            },
            { upsert: true },
        );
        console.debug(`Marked ${imdbId} as indexed into DB`);
    }

    private async init() {
        if (this.connected) {
            return;
        }
        this.connected = true;
        await connect(this.dbConnStr, {
            dbName: this.dbName,
        });
        console.debug(`Connected to ${this.dbConnStr} with ${this.dbName}`);
    }
}
