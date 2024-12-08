import { Schema, connect, model } from "mongoose";

import { IndexedImdb } from "../model/indexed-imdb";
import { IndexedTorrent } from "../model/indexed-torrent";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { TORRENT_FRESH_DURATION } from "../common/constants";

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

type UpsertTorrentOperation = {
    updateOne: {
        filter: {
            _id: string;
        };
        update: {
            $set: {
                seeders: number;
                updatedAt: Date;
            };
            $setOnInsert: {
                size: number;
                name: string;
                imdbId: number;
            };
        };
        upsert: true;
    };
};

type UpdateTorrentImdbOperation = {
    updateOne: {
        filter: {
            _id: string;
        };
        update: {
            $set: {
                seeders: number;
                updatedAt: Date;
                imdbId: number;
            };
        };
    };
};

type IndexTorrentOperation =
    | UpsertTorrentOperation
    | UpdateTorrentImdbOperation;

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

    public async indexTorrents(
        torrents: EnrichedTorrent[],
        indexedTorrents: IndexedTorrent[],
    ): Promise<void> {
        console.debug(
            `Processing ${torrents.length} with the existing of ${indexedTorrents.length} torrents`,
        );
        const indexedTorrentsByHash = new Map<string, IndexedTorrent>(
            indexedTorrents.map((torrent) => [torrent._id, torrent]),
        );
        const newTorrents = torrents.filter(
            (torrent) => !indexedTorrentsByHash.has(torrent.hash),
        );
        const hashes = newTorrents.map((torrent) => torrent.hash);
        const existingTorrents = await indexedTorrentModel.find({
            _id: {
                $in: hashes,
            },
        });
        const existingTorrentsByHash = new Map<string, IndexedTorrent>(
            existingTorrents.map((torrent) => [torrent._id, torrent]),
        );

        const operations = [
            ...this.updateOutDatedTorrents(torrents, indexedTorrentsByHash),
            ...this.updateImdbTorrents(newTorrents, existingTorrentsByHash),
            ...this.upsertTorrents(newTorrents, existingTorrentsByHash),
        ];
        await indexedTorrentModel.bulkWrite(operations);
        console.debug(`Executed ${operations.length} operations to DB`);
    }

    public async markIndexed(imdbId: number): Promise<void> {
        console.debug(`Mark ${imdbId} as indexed.`);
        await indexedImdbModel.updateOne(
            {
                _id: imdbId,
            },
            {
                $set: {
                    lastIndexedAt: new Date(),
                },
            },
            { upsert: true },
        );
        console.debug(`Marked ${imdbId} as indexed into DB`);
    }

    private updateImdbTorrents(
        torrents: EnrichedTorrent[],
        existingTorrentsByHash: Map<string, IndexedTorrent>,
    ): IndexTorrentOperation[] {
        const now = new Date();
        const updateImdbOperations: UpdateTorrentImdbOperation[] = torrents
            .filter((torrent) => {
                const indexedTorrent = existingTorrentsByHash.get(torrent.hash);
                if (!indexedTorrent) {
                    return false;
                }

                return indexedTorrent.imdbId == 0;
            })
            .map((torrent) => ({
                updateOne: {
                    filter: {
                        _id: torrent.hash,
                    },
                    update: {
                        $set: {
                            seeders: torrent.seeds,
                            imdbId: torrent.mediaInfo.imdbId,
                            updatedAt: now,
                        },
                    },
                },
            }));
        updateImdbOperations.forEach((operation) =>
            console.debug(
                `Updating IMDB for ${operation.updateOne.filter._id}`,
            ),
        );
        return updateImdbOperations;
    }

    private upsertTorrents(
        torrents: EnrichedTorrent[],
        existingTorrentsByHash: Map<string, IndexedTorrent>,
    ) {
        const now = new Date();
        const upsertOperations: UpsertTorrentOperation[] = torrents
            .filter((torrent) => !existingTorrentsByHash.has(torrent.hash))
            .map((torrent) => ({
                updateOne: {
                    filter: {
                        _id: torrent.hash,
                    },
                    update: {
                        $set: {
                            seeders: torrent.seeds,
                            updatedAt: now,
                        },
                        $setOnInsert: {
                            size: torrent.size,
                            imdbId: torrent.mediaInfo.imdbId,
                            name: torrent.name,
                        },
                    },
                    upsert: true,
                },
            }));
        upsertOperations.forEach((operation) =>
            console.debug(`Upserting ${operation.updateOne.filter._id}`),
        );
        return upsertOperations;
    }

    private updateOutDatedTorrents(
        torrents: EnrichedTorrent[],
        indexedTorrentsByHash: Map<string, IndexedTorrent>,
    ): IndexTorrentOperation[] {
        const outDatedCutOff = new Date(
            new Date().getTime() - TORRENT_FRESH_DURATION,
        );
        const now = new Date();
        const outDatedTorrents: UpsertTorrentOperation[] = torrents
            .filter((torrent) => {
                const indexedTorrent = indexedTorrentsByHash.get(torrent.hash);
                if (!indexedTorrent) {
                    return false;
                }

                return indexedTorrent.updatedAt < outDatedCutOff;
            })
            .map((torrent) => ({
                updateOne: {
                    filter: {
                        _id: torrent.hash,
                    },
                    update: {
                        $set: {
                            seeders: torrent.seeds,
                            updatedAt: now,
                        },
                        $setOnInsert: {
                            size: torrent.size,
                            name: torrent.name,
                            imdbId: torrent.mediaInfo.imdbId,
                        },
                    },
                    upsert: true,
                },
            }));
        outDatedTorrents.forEach((operation) =>
            console.debug(`Updated outdated ${operation.updateOne.filter._id}`),
        );
        return outDatedTorrents;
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
