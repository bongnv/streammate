import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import {
    MovieTorrentProvider,
    CompleteSeriesTorrentProvider,
    SeasonPackTorrentProvider,
    EpisodeTorrentProvider,
} from "../provider/types";
import { FILE_SIZE_MIN, SEEDS_MAX } from "../common/constants";

export class TorrentService {
    private readonly movieProviders: MovieTorrentProvider[];
    private readonly completeSeriesProviders: CompleteSeriesTorrentProvider[];
    private readonly seasonPackProviders: SeasonPackTorrentProvider[];
    private readonly episodeProviders: EpisodeTorrentProvider[];

    constructor(
        movieProviders: MovieTorrentProvider[] = [],
        completeSeriesProviders: CompleteSeriesTorrentProvider[] = [],
        seasonPackProviders: SeasonPackTorrentProvider[] = [],
        episodeProviders: EpisodeTorrentProvider[] = [],
    ) {
        this.movieProviders = movieProviders;
        this.completeSeriesProviders = completeSeriesProviders;
        this.seasonPackProviders = seasonPackProviders;
        this.episodeProviders = episodeProviders;
    }

    public async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return this.fetchFromProviders(
            this.movieProviders.map((p) => ({
                providerName: p.getName(),
                fetchFn: () => p.fetchMovieTorrents(mediaInfo),
            })),
            mediaInfo,
        );
    }

    public async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return this.fetchFromProviders(
            this.completeSeriesProviders.map((p) => ({
                providerName: p.getName(),
                fetchFn: () => p.fetchCompleteSeriesTorrents(mediaInfo),
            })),
            mediaInfo,
        );
    }

    public async fetchSeasonPackTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return this.fetchFromProviders(
            this.seasonPackProviders.map((p) => ({
                providerName: p.getName(),
                fetchFn: () => p.fetchSeasonPackTorrents(mediaInfo),
            })),
            mediaInfo,
        );
    }

    public async fetchEpisodeTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return this.fetchFromProviders(
            this.episodeProviders.map((p) => ({
                providerName: p.getName(),
                fetchFn: () => p.fetchEpisodeTorrents(mediaInfo),
            })),
            mediaInfo,
        );
    }

    private async fetchFromProviders(
        providers: Array<{
            providerName: string;
            fetchFn: () => Promise<EnrichedTorrent[]>;
        }>,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const allPromises = providers.map(async ({ providerName, fetchFn }) => {
            try {
                const torrents = await fetchFn();
                return {
                    providerName,
                    torrents,
                    success: true as const,
                };
            } catch (error: unknown) {
                return {
                    providerName,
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

    private mergeTorrents(torrents: EnrichedTorrent[]): EnrichedTorrent[] {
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

    private isTorrentOk(torrent: EnrichedTorrent): boolean {
        if (torrent.size < FILE_SIZE_MIN) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} due to torrent size is too small.`,
            );
            return false;
        }

        return true;
    }
}
