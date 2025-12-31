import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentProvider } from "../provider/types";
import { TorrentSearchStrategy } from "./types";
import { IndexingContext } from "./indexing-context";
import { FILE_SIZE_MIN, SEEDS_MAX } from "../common/constants";
import { SearchType } from "../common/types";

export abstract class BaseSearchStrategy implements TorrentSearchStrategy {
    protected abstract readonly providers: TorrentProvider[];
    protected abstract readonly freshnessDuration: number;
    protected abstract readonly searchType: SearchType;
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
        const freshCutOff = new Date(
            new Date().getTime() - this.freshnessDuration,
        );

        // First load - no previous index exists, queue indexing and wait for it
        if (!lastIndexedAt) {
            console.debug(`First load for ${indexKey} - queueing indexing job`);
            const indexedTorrents = await indexedTorrentsPromise;

            const fetchedCandidates = await this.indexingContext.queueIndexing(
                indexKey,
                mediaInfo,
                indexedTorrents,
                () => this.execute(mediaInfo),
            );

            const existingEnriched =
                this.indexingContext.indexedToEnrichedTorrents(
                    indexedTorrents,
                    mediaInfo,
                );

            return {
                candidates: [...fetchedCandidates, ...existingEnriched],
                isDataFresh: false,
            };
        }

        // Fresh data - index is recent enough, use cached torrents
        if (lastIndexedAt > freshCutOff) {
            console.debug(`Indexed data is still fresh: ${lastIndexedAt}`);
            return {
                candidates: this.indexingContext.indexedToEnrichedTorrents(
                    await indexedTorrentsPromise,
                    mediaInfo,
                ),
                isDataFresh: true,
            };
        }

        // Stale data - index is outdated, refresh in background
        console.debug(`Stale index for ${indexKey} - scheduling async refresh`);
        const indexedTorrents = await indexedTorrentsPromise;
        void this.indexingContext.queueIndexing(
            indexKey,
            mediaInfo,
            indexedTorrents,
            () => this.execute(mediaInfo),
        );
        return {
            candidates: this.indexingContext.indexedToEnrichedTorrents(
                indexedTorrents,
                mediaInfo,
            ),
            isDataFresh: false,
        };
    }

    /**
     * Execute the search by fetching from providers and processing results.
     */
    protected async execute(mediaInfo: MediaInfo): Promise<EnrichedTorrent[]> {
        return this.fetchFromProviders(mediaInfo);
    }

    protected async fetchFromProviders(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const allPromises = this.providers.map(async (provider) => {
            try {
                const torrents = await provider.fetchTorrents(
                    this.searchType,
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
