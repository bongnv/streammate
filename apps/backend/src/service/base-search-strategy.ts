import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentProvider } from "../provider/types";
import { TorrentSearchStrategy } from "./types";
import { IndexingContext } from "./indexing-context";
import { FILE_SIZE_MIN, SEEDS_MAX } from "../common/constants";
import { IndexedTorrent } from "../model/indexed-torrent";

export abstract class BaseSearchStrategy<
    T extends TorrentProvider,
> implements TorrentSearchStrategy {
    protected abstract readonly freshnessDuration: number;
    protected abstract readonly strategyName: string;
    protected readonly indexingContext: IndexingContext;

    constructor(indexingContext: IndexingContext) {
        this.indexingContext = indexingContext;
    }

    public getName(): string {
        return this.strategyName;
    }

    protected abstract getIndexKey(mediaInfo: MediaInfo): string;

    /**
     * Fetch torrents from a single provider.
     * Each concrete strategy implements this to call the appropriate capability method.
     */
    protected abstract fetchFromProvider(
        provider: T,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]>;

    /**
     * Get the list of providers for this strategy.
     */
    protected abstract getProviders(): T[];

    /**
     * Fetch torrents from all providers, handling errors and merging results.
     */
    protected async fetchFromProviders(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const providers = this.getProviders();
        const allPromises = providers.map(async (provider) => {
            try {
                const torrents = await this.fetchFromProvider(
                    provider,
                    mediaInfo,
                );
                return {
                    providerName: provider.getName(),
                    torrents,
                    success: true as const,
                };
            } catch (error: unknown) {
                return {
                    providerName: provider.getName(),
                    error,
                    success: false as const,
                };
            }
        });

        const results = await Promise.all(allPromises);
        const allTorrents = results.flatMap((result) => {
            if (result.success) {
                return result.torrents;
            }

            const errorMessage =
                result.error instanceof Error
                    ? result.error.message
                    : String(result.error);
            console.error(
                `Failed to load torrents from ${result.providerName} (${mediaInfo.imdbCode}):`,
                errorMessage,
            );
            if (result.error instanceof Error && result.error.stack) {
                console.debug(
                    `${result.providerName} stack trace:`,
                    result.error.stack,
                );
            }
            return [];
        });

        return this.mergeTorrents(allTorrents).filter((torrent) =>
            this.isTorrentOk(torrent),
        );
    }

    /**
     * Main entry point: search for torrents with caching and indexing.
     */
    public async searchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexKey = this.getIndexKey(mediaInfo);
        const indexedTorrentsPromise =
            this.indexingContext.findIndexedTorrentsByImdbId(mediaInfo.imdbId);
        const lastIndexedAt =
            await this.indexingContext.getLastIndexedAt(indexKey);

        // First load - no previous index exists, queue indexing and wait for it
        if (!lastIndexedAt) {
            return this.handleFirstLoad(
                indexKey,
                mediaInfo,
                indexedTorrentsPromise,
            );
        }

        // Check if data is fresh
        const isFresh = this.isDataFresh(lastIndexedAt);

        // Fresh data - return cached torrents immediately
        if (isFresh) {
            console.debug(`Indexed data is still fresh: ${lastIndexedAt}`);
            return this.buildCandidatesFromCache(
                mediaInfo,
                indexedTorrentsPromise,
                true,
            );
        }

        // Stale data - return cached data and refresh in background
        return this.handleStaleData(
            indexKey,
            mediaInfo,
            indexedTorrentsPromise,
        );
    }

    private async handleFirstLoad(
        indexKey: string,
        mediaInfo: MediaInfo,
        indexedTorrentsPromise: Promise<IndexedTorrent[]>,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        console.debug(`First load for ${indexKey} - queueing indexing job`);
        const indexedTorrents = await indexedTorrentsPromise;

        const fetchedCandidates = await this.indexingContext.queueIndexing(
            indexKey,
            mediaInfo,
            indexedTorrents,
            () => this.fetchFromProviders(mediaInfo),
        );

        const existingCandidates =
            this.indexingContext.indexedToEnrichedTorrents(
                indexedTorrents,
                mediaInfo,
            );

        return {
            candidates: [...fetchedCandidates, ...existingCandidates],
            isDataFresh: false,
        };
    }

    private async handleStaleData(
        indexKey: string,
        mediaInfo: MediaInfo,
        indexedTorrentsPromise: Promise<IndexedTorrent[]>,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        console.debug(`Stale index for ${indexKey} - scheduling async refresh`);
        const indexedTorrents = await indexedTorrentsPromise;

        // Refresh in background
        void this.indexingContext.queueIndexing(
            indexKey,
            mediaInfo,
            indexedTorrents,
            () => this.fetchFromProviders(mediaInfo),
        );

        return this.buildCandidatesFromCache(mediaInfo, indexedTorrents, false);
    }

    private async buildCandidatesFromCache(
        mediaInfo: MediaInfo,
        indexedTorrentsOrPromise: IndexedTorrent[] | Promise<IndexedTorrent[]>,
        isDataFresh: boolean,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexedTorrents = await Promise.resolve(indexedTorrentsOrPromise);
        return {
            candidates: this.indexingContext.indexedToEnrichedTorrents(
                indexedTorrents,
                mediaInfo,
            ),
            isDataFresh,
        };
    }

    private isDataFresh(lastIndexedAt: Date): boolean {
        const freshCutOff = new Date(
            new Date().getTime() - this.freshnessDuration,
        );
        return lastIndexedAt > freshCutOff;
    }

    protected mergeTorrents(torrents: EnrichedTorrent[]): EnrichedTorrent[] {
        const torrentsByHash = new Map<string, EnrichedTorrent>();
        for (const torrent of torrents) {
            const existingTorrent = torrentsByHash.get(torrent.hash);
            if (existingTorrent) {
                console.debug(
                    `Merge ${existingTorrent.name} with ${torrent.name} for ${torrent.hash}`,
                );
                torrentsByHash.set(torrent.hash, {
                    ...existingTorrent,
                    seeds: Math.min(
                        Math.max(existingTorrent.seeds, torrent.seeds),
                        SEEDS_MAX,
                    ),
                    size: Math.max(existingTorrent.size, torrent.size),
                    name:
                        existingTorrent.name.length > torrent.name.length
                            ? existingTorrent.name
                            : torrent.name,
                    metadata:
                        existingTorrent.name.length > torrent.name.length
                            ? existingTorrent.metadata
                            : torrent.metadata,
                });
            } else {
                torrentsByHash.set(torrent.hash, torrent);
            }
        }

        return [...torrentsByHash.values()];
    }

    protected isTorrentOk(torrent: EnrichedTorrent): boolean {
        if (torrent.size < FILE_SIZE_MIN) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} due to torrent size is too small.`,
            );
            return false;
        }

        return true;
    }
}
