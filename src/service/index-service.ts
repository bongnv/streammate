import { EnrichedTorrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import { TorrentSearchStrategy } from "./types";

export class IndexService {
    private readonly movieStrategy: TorrentSearchStrategy;
    private readonly completeSeriesStrategy: TorrentSearchStrategy;
    private readonly seasonPackStrategy: TorrentSearchStrategy;
    private readonly episodeStrategy: TorrentSearchStrategy;

    constructor({
        movieStrategy,
        completeSeriesStrategy,
        seasonPackStrategy,
        episodeStrategy,
    }: {
        movieStrategy: TorrentSearchStrategy;
        completeSeriesStrategy: TorrentSearchStrategy;
        seasonPackStrategy: TorrentSearchStrategy;
        episodeStrategy: TorrentSearchStrategy;
    }) {
        this.movieStrategy = movieStrategy;
        this.completeSeriesStrategy = completeSeriesStrategy;
        this.seasonPackStrategy = seasonPackStrategy;
        this.episodeStrategy = episodeStrategy;
    }

    /**
     * Gets enriched torrent candidates for the given media.
     * Delegates to the appropriate strategy which handles caching, indexing, and fetching.
     */
    public async getCandidates(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        if (mediaInfo.contentType === ContentType.MOVIE) {
            return this.movieStrategy.searchTorrents(mediaInfo);
        } else {
            return this.getCandidatesForSeries(mediaInfo);
        }
    }

    /**
     * Gets candidates for series by fetching from all three search types concurrently.
     * Each search type has its own index marker and is managed independently by its strategy.
     */
    private async getCandidatesForSeries(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        // Run all three search types concurrently
        const [completeSeriesResult, seasonPackResult, episodeResult] =
            await Promise.all([
                this.completeSeriesStrategy.searchTorrents(mediaInfo),
                this.seasonPackStrategy.searchTorrents(mediaInfo),
                this.episodeStrategy.searchTorrents(mediaInfo),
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
}
