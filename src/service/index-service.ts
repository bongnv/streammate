import { EnrichedTorrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import { TorrentSearchStrategy } from "./types";
import { SearchType } from "../common/types";

export class IndexService {
    private readonly strategies: Map<SearchType, TorrentSearchStrategy>;

    constructor({
        strategies,
    }: {
        strategies: Map<SearchType, TorrentSearchStrategy>;
    }) {
        this.strategies = strategies;
    }

    /**
     * Gets enriched torrent candidates for the given media.
     * Delegates to the appropriate strategy which handles caching, indexing, and fetching.
     */
    public async getCandidates(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        if (mediaInfo.contentType === ContentType.MOVIE) {
            const strategy = this.strategies.get(SearchType.MOVIE);
            if (!strategy) {
                throw new Error(
                    `No strategy found for search type: ${SearchType.MOVIE}`,
                );
            }
            return strategy.searchTorrents(mediaInfo);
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
        const completeSeriesStrategy = this.strategies.get(
            SearchType.COMPLETE_SERIES,
        );
        const seasonPackStrategy = this.strategies.get(SearchType.SEASON_PACK);
        const episodeStrategy = this.strategies.get(SearchType.EPISODE);

        if (
            !completeSeriesStrategy ||
            !seasonPackStrategy ||
            !episodeStrategy
        ) {
            throw new Error("Missing required strategies for series search");
        }

        // Run all three search types concurrently
        const [completeSeriesResult, seasonPackResult, episodeResult] =
            await Promise.all([
                completeSeriesStrategy.searchTorrents(mediaInfo),
                seasonPackStrategy.searchTorrents(mediaInfo),
                episodeStrategy.searchTorrents(mediaInfo),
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
