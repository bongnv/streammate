import { IndexedTorrent } from "../model/indexed-torrent";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { IndexedTorrentRepository, IndexedImdbRepository } from "./repository";
import { parseMetadata } from "./torrent-parser";
import { KeyedPromiseQueue } from "../common/promise-queue";
import {
    DEFAULT_INDEX_FRESH_DURATION,
    EPISODE_INDEX_FRESH_DURATION,
    TORRENT_FRESH_DURATION,
} from "../common/constants";

type UpsertTorrentOperation = {
    updateOne: {
        filter: { _id: string };
        update: {
            $set: {
                seeders: number;
                updatedAt: Date;
                lastCachedAt?: Date;
            };
            $setOnInsert: { size: number; name: string; imdbId: number };
        };
        upsert: true;
    };
};

type IndexTorrentOperation = UpsertTorrentOperation;

/**
 * Helper class that provides caching and indexing operations for strategies.
 * This encapsulates the repository interactions and queue management.
 */
export class IndexingContext {
    private readonly indexingQueue: KeyedPromiseQueue<
        string,
        EnrichedTorrent[]
    >;

    constructor(
        private readonly torrentRepository: IndexedTorrentRepository,
        private readonly imdbRepository: IndexedImdbRepository,
    ) {
        this.indexingQueue = new KeyedPromiseQueue<string, EnrichedTorrent[]>();
    }

    async getLastIndexedAt(indexKey: string): Promise<Date | undefined> {
        return await this.imdbRepository.getLastIndexedAt(indexKey);
    }

    async markIndexed(indexKey: string): Promise<void> {
        await this.imdbRepository.markIndexed(indexKey);
    }

    async findIndexedTorrentsByImdbId(
        imdbId: number,
    ): Promise<IndexedTorrent[]> {
        return await this.torrentRepository.findByImdbId(imdbId);
    }

    indexedToEnrichedTorrents(
        indexedTorrents: IndexedTorrent[],
        mediaInfo: MediaInfo,
    ): EnrichedTorrent[] {
        return indexedTorrents.map((indexedTorrent) => ({
            ...this.toEnrichedTorrent(
                {
                    hash: indexedTorrent._id,
                    name: indexedTorrent.name,
                    seeds: indexedTorrent.seeders,
                    size: indexedTorrent.size,
                },
                mediaInfo,
            ),
            lastCachedAt: indexedTorrent.lastCachedAt,
        }));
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

    /**
     * Queue indexing of torrents using the indexing queue with deduplication.
     */
    queueIndexing(
        indexKey: string,
        mediaInfo: MediaInfo,
        indexedTorrents: IndexedTorrent[],
        fetchTorrents: () => Promise<EnrichedTorrent[]>,
    ): Promise<EnrichedTorrent[]> {
        return this.indexingQueue.push(indexKey, async () => {
            console.debug(`Queue handler: Processing ${indexKey}`);

            // Check at execution time so duplicate queued refreshes can no-op.
            const lastIndexedAt = await this.getLastIndexedAt(indexKey);
            if (this.isIndexFresh(lastIndexedAt, mediaInfo)) {
                console.debug(
                    `Job for ${indexKey} already indexed at ${lastIndexedAt}, skipping`,
                );
                // Return existing indexed torrents for this imdbId
                const existingIndexedTorrents =
                    await this.torrentRepository.findByImdbId(mediaInfo.imdbId);
                return this.indexedToEnrichedTorrents(
                    existingIndexedTorrents,
                    mediaInfo,
                );
            }

            const fetchedTorrents = await fetchTorrents();

            console.debug(
                `Queue handler: Processing ${indexKey} with ${fetchedTorrents.length} torrents`,
            );

            try {
                await this.indexTorrents(fetchedTorrents, indexedTorrents);

                // Mark as indexed AFTER indexing completes to prevent race conditions
                await this.markIndexed(indexKey);

                console.debug(
                    `Queue handler: Completed indexing for ${indexKey}`,
                );
            } catch (error) {
                console.warn(
                    `Failed to cache indexed torrents for ${indexKey}; returning fetched torrents without caching them.`,
                    error,
                );
                return fetchedTorrents;
            }

            return fetchedTorrents;
        });
    }

    isIndexFresh(
        lastIndexedAt: Date | undefined,
        mediaInfo: MediaInfo,
    ): boolean {
        if (!lastIndexedAt) {
            return false;
        }

        const freshCutOff = new Date(
            new Date().getTime() - this.getFreshnessDuration(mediaInfo),
        );
        return lastIndexedAt > freshCutOff;
    }

    private getFreshnessDuration(mediaInfo: MediaInfo): number {
        if (mediaInfo.episode > 0) {
            return EPISODE_INDEX_FRESH_DURATION;
        }

        return DEFAULT_INDEX_FRESH_DURATION;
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
            ...this.upsertTorrents(newTorrents, existingTorrentsByHash),
        ];

        await this.torrentRepository.bulkWrite(operations);
    }

    private upsertTorrents(
        torrents: EnrichedTorrent[],
        existingTorrentsByHash: Map<string, IndexedTorrent>,
    ): IndexTorrentOperation[] {
        const now = new Date();
        const upsertOperations: UpsertTorrentOperation[] = torrents
            .filter((torrent) => !existingTorrentsByHash.has(torrent.hash))
            .map((torrent) => ({
                updateOne: {
                    filter: { _id: torrent.hash },
                    update: {
                        $set: this.buildMutableTorrentFields(torrent, now),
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
                if (indexedTorrent.imdbId === 0) {
                    console.debug(
                        `Skip indexing archived torrent ${indexedTorrent.name}, ${indexedTorrent._id}`,
                    );
                    return false;
                }
                if (indexedTorrent.seeders < 0) {
                    console.debug(
                        `Skip indexing ${indexedTorrent.name}, ${indexedTorrent._id} due to invalid seeds ${indexedTorrent.seeders}`,
                    );
                    return false;
                }
                return (
                    indexedTorrent.updatedAt < outDatedCutOff &&
                    torrent.seeds > indexedTorrent.seeders
                );
            })
            .map((torrent) => ({
                updateOne: {
                    filter: { _id: torrent.hash },
                    update: {
                        $set: this.buildMutableTorrentFields(torrent, now),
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

    private buildMutableTorrentFields(
        torrent: EnrichedTorrent,
        updatedAt: Date,
    ): {
        seeders: number;
        updatedAt: Date;
        lastCachedAt?: Date;
    } {
        return {
            seeders: torrent.seeds,
            updatedAt,
            ...(torrent.lastCachedAt
                ? { lastCachedAt: torrent.lastCachedAt }
                : {}),
        };
    }
}
