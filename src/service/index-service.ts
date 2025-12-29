import { Collection, MongoClient, Db } from "mongodb";

import { IndexedImdb } from "../model/indexed-imdb";
import { IndexedTorrent } from "../model/indexed-torrent";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import {
    TORRENT_FRESH_DURATION,
    INDEX_FRESH_DURATION,
} from "../common/constants";
import { TorrentService } from "./torrent-service";
import { parseMetadata } from "./torrent-parser";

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
    private readonly torrentService: TorrentService;

    private connected: boolean = false;
    private indexedImdbCollection: Collection<IndexedImdb> | undefined;
    private indexedTorrentCollection: Collection<IndexedTorrent> | undefined;

    constructor({
        dbConnStr,
        dbName,
        torrentService,
    }: {
        dbConnStr: string;
        dbName: string;
        torrentService: TorrentService;
    }) {
        this.torrentService = torrentService;
        this.connectPromise = this.connect({ dbConnStr, dbName });
    }

    /**
     * Generates index key for complete series or movies
     */
    private getCompleteSeriesIndexKey(imdbId: number): string {
        return `${imdbId}`;
    }

    /**
     * Generates index key for season pack
     */
    private getSeasonIndexKey(imdbId: number, season: number): string {
        return `${imdbId}:${season}`;
    }

    /**
     * Generates index key for episode
     */
    private getEpisodeIndexKey(
        imdbId: number,
        season: number,
        episode: number,
    ): string {
        return `${imdbId}:${season}:${episode}`;
    }

    public async getLastIndexedAt(indexKey: string): Promise<Date | undefined> {
        await this.init();
        const indexImdb = await this.indexedImdbCollection!.findOne({
            _id: indexKey,
        });
        console.debug(`Fetched last index time for ${indexKey}`);
        return indexImdb?.lastIndexedAt;
    }

    /**
     * Gets enriched torrent candidates for the given media.
     * Handles fetching from providers, caching, and background indexing.
     * Returns both the candidates and whether the data is fresh.
     */
    public async getCandidates(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        if (mediaInfo.contentType === ContentType.MOVIE) {
            return this.getCandidatesForMovie(mediaInfo);
        } else {
            return this.getCandidatesForSeries(mediaInfo);
        }
    }

    /**
     * Gets candidates for movies or complete series.
     * Uses a single index key based on imdbId.
     */
    private async getCandidatesForMovie(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexKey = this.getCompleteSeriesIndexKey(mediaInfo.imdbId);
        const indexedTorrentsPromise = this.getIndexedTorrents(
            mediaInfo.imdbId,
        );
        const lastIndexedAt = await this.getLastIndexedAt(indexKey);
        const freshCutOff = new Date(
            new Date().getTime() - INDEX_FRESH_DURATION,
        );

        // First load - no previous index exists, fetch fresh torrents and trigger async indexing
        if (!lastIndexedAt) {
            console.debug(
                `First load for ${mediaInfo.imdbId} - fetching torrents and scheduling async indexing`,
            );
            const torrents =
                await this.torrentService.fetchMovieTorrents(mediaInfo);
            const indexedTorrents = await indexedTorrentsPromise;

            this.scheduleAsyncIndexing(
                indexKey,
                mediaInfo,
                indexedTorrents,
                torrents,
            );

            return {
                candidates: [
                    ...torrents,
                    ...this.indexedToEnrichedTorrents(
                        indexedTorrents,
                        mediaInfo,
                    ),
                ],
                isDataFresh: false,
            };
        }

        // Fresh data - index is recent enough, use cached torrents
        if (lastIndexedAt > freshCutOff) {
            console.debug(`Indexed data is still fresh: ${lastIndexedAt}`);
            return {
                candidates: this.indexedToEnrichedTorrents(
                    await indexedTorrentsPromise,
                    mediaInfo,
                ),
                isDataFresh: true,
            };
        }

        // Stale data - index is outdated, refresh in background
        console.debug(
            `Stale index for ${mediaInfo.imdbId} - scheduling async refresh`,
        );
        const indexedTorrents = await indexedTorrentsPromise;
        this.scheduleAsyncIndexing(indexKey, mediaInfo, indexedTorrents);
        return {
            candidates: this.indexedToEnrichedTorrents(
                indexedTorrents,
                mediaInfo,
            ),
            isDataFresh: false,
        };
    }

    /**
     * Gets candidates for series by fetching from all three search types concurrently.
     * Each search type has its own index marker and is managed independently.
     */
    private async getCandidatesForSeries(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        // Run all three search types concurrently
        const [completeSeriesResult, seasonPackResult, episodeResult] =
            await Promise.all([
                this.getCandidatesForCompleteSeries(mediaInfo),
                this.getCandidatesForSeasonPack(mediaInfo),
                this.getCandidatesForEpisode(mediaInfo),
            ]);

        // Combine all candidates
        const allCandidates = [
            ...completeSeriesResult.candidates,
            ...seasonPackResult.candidates,
            ...episodeResult.candidates,
        ];

        // Data is fresh only if ALL sources are fresh
        const isDataFresh =
            completeSeriesResult.isDataFresh &&
            seasonPackResult.isDataFresh &&
            episodeResult.isDataFresh;

        return {
            candidates: allCandidates,
            isDataFresh,
        };
    }

    /**
     * Gets candidates for complete series search.
     */
    private async getCandidatesForCompleteSeries(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexKey = this.getCompleteSeriesIndexKey(mediaInfo.imdbId);
        return this.getCandidatesForSearchType(indexKey, mediaInfo, () =>
            this.torrentService.fetchCompleteSeriesTorrents(mediaInfo),
        );
    }

    /**
     * Gets candidates for season pack search.
     */
    private async getCandidatesForSeasonPack(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexKey = this.getSeasonIndexKey(
            mediaInfo.imdbId,
            mediaInfo.season,
        );
        return this.getCandidatesForSearchType(indexKey, mediaInfo, () =>
            this.torrentService.fetchSeasonPackTorrents(mediaInfo),
        );
    }

    /**
     * Gets candidates for episode search.
     */
    private async getCandidatesForEpisode(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexKey = this.getEpisodeIndexKey(
            mediaInfo.imdbId,
            mediaInfo.season,
            mediaInfo.episode,
        );
        return this.getCandidatesForSearchType(indexKey, mediaInfo, () =>
            this.torrentService.fetchEpisodeTorrents(mediaInfo),
        );
    }

    /**
     * Generic method to get candidates for a specific search type.
     * Handles caching, freshness checks, and background indexing.
     */
    private async getCandidatesForSearchType(
        indexKey: string,
        mediaInfo: MediaInfo,
        fetchFn: () => Promise<EnrichedTorrent[]>,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexedTorrentsPromise = this.getIndexedTorrents(
            mediaInfo.imdbId,
        );
        const lastIndexedAt = await this.getLastIndexedAt(indexKey);
        const freshCutOff = new Date(
            new Date().getTime() - INDEX_FRESH_DURATION,
        );

        // First load - no previous index exists, fetch fresh torrents and trigger async indexing
        if (!lastIndexedAt) {
            console.debug(
                `First load for ${indexKey} - fetching torrents and scheduling async indexing`,
            );
            const torrents = await fetchFn();
            const indexedTorrents = await indexedTorrentsPromise;

            this.scheduleAsyncIndexing(
                indexKey,
                mediaInfo,
                indexedTorrents,
                torrents,
            );

            return {
                candidates: [
                    ...torrents,
                    ...this.indexedToEnrichedTorrents(
                        indexedTorrents,
                        mediaInfo,
                    ),
                ],
                isDataFresh: false,
            };
        }

        // Fresh data - index is recent enough, use cached torrents
        if (lastIndexedAt > freshCutOff) {
            console.debug(`Indexed data is still fresh: ${lastIndexedAt}`);
            return {
                candidates: this.indexedToEnrichedTorrents(
                    await indexedTorrentsPromise,
                    mediaInfo,
                ),
                isDataFresh: true,
            };
        }

        // Stale data - index is outdated, refresh in background
        console.debug(`Stale index for ${indexKey} - scheduling async refresh`);
        const indexedTorrents = await indexedTorrentsPromise;
        this.scheduleAsyncIndexing(indexKey, mediaInfo, indexedTorrents);
        return {
            candidates: this.indexedToEnrichedTorrents(
                indexedTorrents,
                mediaInfo,
            ),
            isDataFresh: false,
        };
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

    public async markIndexed(indexKey: string): Promise<void> {
        await this.init();
        console.debug(`Mark ${indexKey} as indexed.`);
        await this.indexedImdbCollection!.updateOne(
            {
                _id: indexKey,
            },
            {
                $set: {
                    lastIndexedAt: new Date(),
                },
            },
            { upsert: true },
        );
        console.debug(`Marked ${indexKey} as indexed into DB`);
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

                if (indexedTorrent.seeders < 0) {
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

    /**
     * Schedules asynchronous indexing of torrents in the background.
     * Fetches fresh torrents (if not provided), updates the index, and marks as indexed
     * when complete. Safe for concurrent runs - MongoDB upserts handle race conditions.
     */
    private scheduleAsyncIndexing(
        indexKey: string,
        mediaInfo: MediaInfo,
        indexedTorrents: IndexedTorrent[],
        torrents?: EnrichedTorrent[],
    ): void {
        (async () => {
            // If torrents are already fetched, use them; otherwise fetch them based on content type
            const fetchedTorrents =
                torrents || (await this.fetchForIndexKey(indexKey, mediaInfo));

            console.debug(
                `Async indexing for ${indexKey}: fetched ${fetchedTorrents.length} torrents`,
            );

            await this.indexTorrents(fetchedTorrents, indexedTorrents);

            // Mark as indexed AFTER indexing completes to prevent race conditions
            await this.markIndexed(indexKey);

            console.debug(`Completed indexing for ${indexKey}`);
        })().catch((error) => {
            console.error(`Failed to index torrents for ${indexKey}:`, error);
        });
    }

    /**
     * Fetches torrents based on the index key format.
     * Determines which fetch method to call based on the key structure.
     */
    private async fetchForIndexKey(
        indexKey: string,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const parts = indexKey.split(":");

        if (parts.length === 1) {
            // Complete series or movie (just imdbId)
            if (mediaInfo.contentType === ContentType.MOVIE) {
                return this.torrentService.fetchMovieTorrents(mediaInfo);
            } else {
                return this.torrentService.fetchCompleteSeriesTorrents(
                    mediaInfo,
                );
            }
        } else if (parts.length === 2) {
            // Season pack (imdbId:season)
            return this.torrentService.fetchSeasonPackTorrents(mediaInfo);
        } else if (parts.length === 3) {
            // Episode (imdbId:season:episode)
            return this.torrentService.fetchEpisodeTorrents(mediaInfo);
        }

        throw new Error(`Invalid index key format: ${indexKey}`);
    }

    private indexedToEnrichedTorrents(
        indexedTorrents: IndexedTorrent[],
        mediaInfo: MediaInfo,
    ): EnrichedTorrent[] {
        return indexedTorrents
            .map((indexedTorrent) => ({
                hash: indexedTorrent._id,
                name: indexedTorrent.name,
                seeds: indexedTorrent.seeders,
                size: indexedTorrent.size,
            }))
            .map((torrent) => this.toEnrichedTorrent(torrent, mediaInfo));
    }

    private toEnrichedTorrent(
        torrent: Torrent,
        mediaInfo: MediaInfo,
    ): EnrichedTorrent {
        return {
            ...torrent,
            metadata: parseMetadata(torrent.name),
            mediaInfo: mediaInfo,
        };
    }
}
