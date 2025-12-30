import { IndexedTorrent } from "../model/indexed-torrent";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import {
    TORRENT_FRESH_DURATION,
    INDEX_FRESH_DURATION,
} from "../common/constants";
import { TorrentService } from "./torrent-service";
import { parseMetadata } from "./torrent-parser";
import { KeyedPromiseQueue } from "../common/promise-queue";
import { IndexedTorrentRepository, IndexedImdbRepository } from "./repository";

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
    private readonly torrentService: TorrentService;
    private readonly indexingQueue: KeyedPromiseQueue<string, IndexedTorrent[]>;
    private readonly torrentRepository: IndexedTorrentRepository;
    private readonly imdbRepository: IndexedImdbRepository;

    constructor({
        torrentService,
        torrentRepository,
        imdbRepository,
    }: {
        torrentService: TorrentService;
        torrentRepository: IndexedTorrentRepository;
        imdbRepository: IndexedImdbRepository;
    }) {
        this.torrentService = torrentService;
        this.indexingQueue = new KeyedPromiseQueue<string, IndexedTorrent[]>();
        this.torrentRepository = torrentRepository;
        this.imdbRepository = imdbRepository;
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

    private async getLastIndexedAt(
        indexKey: string,
    ): Promise<Date | undefined> {
        return await this.imdbRepository.getLastIndexedAt(indexKey);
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
        return this.getCandidatesForSearchType(indexKey, mediaInfo, () =>
            this.torrentService.fetchMovieTorrents(mediaInfo),
        );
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

        _fetchFn: () => Promise<EnrichedTorrent[]>,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexedTorrentsPromise = this.getIndexedTorrents(
            mediaInfo.imdbId,
        );
        const lastIndexedAt = await this.getLastIndexedAt(indexKey);
        const freshCutOff = new Date(
            new Date().getTime() - INDEX_FRESH_DURATION,
        );

        // First load - no previous index exists, queue indexing and wait for it
        if (!lastIndexedAt) {
            console.debug(`First load for ${indexKey} - queueing indexing job`);
            const indexedTorrents = await indexedTorrentsPromise;

            const freshIndexedTorrents = await this.queueIndexing(
                indexKey,
                mediaInfo,
                indexedTorrents,
            );

            return {
                candidates: this.indexedToEnrichedTorrents(
                    freshIndexedTorrents,
                    mediaInfo,
                ),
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
        this.queueIndexing(indexKey, mediaInfo, indexedTorrents);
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
        return await this.torrentRepository.findByHash(hash);
    }

    public async indexTorrent(torrent: IndexedTorrent): Promise<void> {
        await this.torrentRepository.upsert(torrent);
    }

    public async getIndexedTorrents(imdbId: number): Promise<IndexedTorrent[]> {
        return await this.torrentRepository.findByImdbId(imdbId);
    }

    private async indexTorrents(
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
        const newHashes = newTorrents.map((torrent) => torrent.hash);
        const existingTorrents =
            await this.torrentRepository.findByHashes(newHashes);
        const existingTorrentsByHash = new Map<string, IndexedTorrent>(
            existingTorrents.map((torrent) => [torrent._id, torrent]),
        );

        const operations = [
            ...this.updateOutDatedTorrents(torrents, indexedTorrentsByHash),
            ...this.updateImdbTorrents(newTorrents, existingTorrentsByHash),
            ...this.upsertTorrents(newTorrents, existingTorrentsByHash),
        ];

        await this.torrentRepository.bulkWrite(operations);
    }

    public async markIndexed(indexKey: string): Promise<void> {
        await this.imdbRepository.markIndexed(indexKey);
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

    /**
     * Queue indexing of torrents using the indexing queue with deduplication.
     * The queue ensures:
     * - Only one job per indexKey runs at a time
     * - Duplicate jobs for the same indexKey are merged (latest data wins)
     * - Proper sequencing and error handling
     * - No race conditions during concurrent requests
     * Returns the indexed torrents after processing completes.
     */
    private queueIndexing(
        indexKey: string,
        mediaInfo: MediaInfo,
        indexedTorrents: IndexedTorrent[],
    ): Promise<IndexedTorrent[]> {
        return this.indexingQueue.push(indexKey, async () => {
            console.debug(`Queue handler: Processing ${indexKey}`);

            // Check if this job was already completed by another request
            const lastIndexedAt = await this.getLastIndexedAt(indexKey);
            if (lastIndexedAt) {
                console.debug(
                    `Job for ${indexKey} already indexed at ${lastIndexedAt}, skipping`,
                );
                // Return existing indexed torrents for this imdbId
                return await this.getIndexedTorrents(mediaInfo.imdbId);
            }

            const fetchedTorrents = await this.fetchForIndexKey(
                indexKey,
                mediaInfo,
            );

            console.debug(
                `Queue handler: Processing ${indexKey} with ${fetchedTorrents.length} torrents`,
            );

            await this.indexTorrents(fetchedTorrents, indexedTorrents);

            // Mark as indexed AFTER indexing completes to prevent race conditions
            await this.markIndexed(indexKey);

            console.debug(`Queue handler: Completed indexing for ${indexKey}`);

            return this.enrichedToIndexedTorrents(fetchedTorrents, mediaInfo);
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

    private enrichedToIndexedTorrents(
        enrichedTorrents: EnrichedTorrent[],
        mediaInfo: MediaInfo,
    ): IndexedTorrent[] {
        const now = new Date();
        return enrichedTorrents.map((torrent) => ({
            _id: torrent.hash,
            name: torrent.name,
            seeders: torrent.seeds,
            size: torrent.size,
            imdbId: mediaInfo.imdbId,
            updatedAt: now,
        }));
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
