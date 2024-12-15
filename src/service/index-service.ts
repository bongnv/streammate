import { Collection, MongoClient, Db } from "mongodb";

import { IndexedImdb } from "../model/indexed-imdb";
import { IndexedTorrent } from "../model/indexed-torrent";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { SEEDS_MAX, TORRENT_FRESH_DURATION } from "../common/constants";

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
    private readonly connectPromise: Promise<void>;

    private connected: boolean = false;
    private indexedImdbCollection: Collection<IndexedImdb> | undefined;
    private indexedTorrentCollection: Collection<IndexedTorrent> | undefined;

    constructor({ dbConnStr, dbName }: { dbConnStr: string; dbName: string }) {
        this.connectPromise = this.connect({ dbConnStr, dbName });
    }

    public async getLastIndexedAt(imdbId: number): Promise<Date | undefined> {
        await this.init();
        const indexImdb = await this.indexedImdbCollection!.findOne({
            _id: imdbId,
        });
        console.debug(`Fetched last index time for ${imdbId}`);
        return indexImdb?.lastIndexedAt;
    }

    public async getIndexedTorrent(
        hash: string,
    ): Promise<IndexedTorrent | null> {
        await this.init();
        console.debug(`Loading torrent ${hash}`);
        return await this.indexedTorrentCollection!.findOne({
            _id: hash,
        });
    }

    public async indexTorrent(torrent: IndexedTorrent): Promise<void> {
        await this.init();
        await this.indexedTorrentCollection!.updateOne(
            {
                _id: torrent._id,
            },
            {
                $set: {
                    seeders: torrent.seeders,
                    name: torrent.name,
                    size: torrent.size,
                    updatedAt: new Date(),
                    imdbId: torrent.imdbId,
                },
            },
            { upsert: true },
        );
    }

    public async getIndexedTorrents(imdbId: number): Promise<IndexedTorrent[]> {
        await this.init();
        console.debug(`Fetching indexed torrents for ${imdbId}`);
        const torrents = await this.indexedTorrentCollection!.find({
            imdbId: imdbId,
        }).toArray();
        console.debug(`Found ${torrents.length} from DB`);
        return torrents;
    }

    public async indexTorrents(
        torrents: EnrichedTorrent[],
        indexedTorrents: IndexedTorrent[],
    ): Promise<void> {
        await this.init();
        console.debug(
            `Processing ${torrents.length} with the existing of ${indexedTorrents.length} torrents`,
        );
        const indexedTorrentsByHash = new Map<string, IndexedTorrent>(
            indexedTorrents.map((torrent) => [torrent._id, torrent]),
        );
        const newTorrents = torrents.filter(
            (torrent) => !indexedTorrentsByHash.has(torrent.hash),
        );
        const newHashes = newTorrents.map((torrent) => torrent.hash);
        const existingTorrents = await this.indexedTorrentCollection!.find({
            _id: {
                $in: newHashes,
            },
        }).toArray();
        const existingTorrentsByHash = new Map<string, IndexedTorrent>(
            existingTorrents.map((torrent) => [torrent._id, torrent]),
        );

        const operations = [
            ...this.updateOutDatedTorrents(torrents, indexedTorrentsByHash),
            ...this.updateImdbTorrents(newTorrents, existingTorrentsByHash),
            ...this.upsertTorrents(newTorrents, existingTorrentsByHash),
        ];

        if (operations.length > 0) {
            await this.indexedTorrentCollection!.bulkWrite(operations);
            console.debug(`Executed ${operations.length} operations to DB`);
        }
    }

    public async markIndexed(imdbId: number): Promise<void> {
        await this.init();
        console.debug(`Mark ${imdbId} as indexed.`);
        await this.indexedImdbCollection!.updateOne(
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

                if (
                    indexedTorrent.seeders < 0 ||
                    indexedTorrent.seeders > SEEDS_MAX
                ) {
                    console.debug(
                        `Skip indexing ${indexedTorrent.name}, ${indexedTorrent._id} due to invalid seeds ${indexedTorrent.seeders}`,
                    );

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

    private async init(): Promise<void> {
        if (this.connected) {
            return;
        }

        await this.connectPromise;
        this.connected = true;
    }

    private async connect({
        dbConnStr,
        dbName,
    }: {
        dbConnStr: string;
        dbName: string;
    }): Promise<void> {
        const client = new MongoClient(dbConnStr);
        await client.connect();
        const db: Db = client.db(dbName);
        this.indexedImdbCollection = db.collection<IndexedImdb>("IndexedImdb");
        this.indexedTorrentCollection =
            db.collection<IndexedTorrent>("IndexedTorrent");
        console.debug(`Connected to ${dbConnStr} with ${dbName}`);
    }
}
