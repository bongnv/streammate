import {
    MovieTorrentProvider,
    CompleteSeriesTorrentProvider,
    SeasonPackTorrentProvider,
    EpisodeTorrentProvider,
} from "../provider/types";
import { BaseSearchStrategy } from "./base-search-strategy";
import {
    DEFAULT_INDEX_FRESH_DURATION,
    EPISODE_INDEX_FRESH_DURATION,
} from "../common/constants";
import { MediaInfo } from "../model/media-info";
import { IndexingContext } from "./indexing-context";
import { EnrichedTorrent } from "../model/enriched-torrent";

export class MovieSearchStrategy extends BaseSearchStrategy<MovieTorrentProvider> {
    protected readonly strategyName = "MovieSearchStrategy";
    protected readonly freshnessDuration = DEFAULT_INDEX_FRESH_DURATION;
    private readonly providers: MovieTorrentProvider[];

    constructor(
        providers: MovieTorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}`;
    }

    protected getProviders(): MovieTorrentProvider[] {
        return this.providers;
    }

    protected async fetchFromProvider(
        provider: MovieTorrentProvider,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return provider.fetchMovieTorrents(mediaInfo);
    }
}

export class CompleteSeriesSearchStrategy extends BaseSearchStrategy<CompleteSeriesTorrentProvider> {
    protected readonly strategyName = "CompleteSeriesSearchStrategy";
    protected readonly freshnessDuration = DEFAULT_INDEX_FRESH_DURATION;
    private readonly providers: CompleteSeriesTorrentProvider[];

    constructor(
        providers: CompleteSeriesTorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}`;
    }

    protected getProviders(): CompleteSeriesTorrentProvider[] {
        return this.providers;
    }

    protected async fetchFromProvider(
        provider: CompleteSeriesTorrentProvider,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return provider.fetchCompleteSeriesTorrents(mediaInfo);
    }
}

export class SeasonPackSearchStrategy extends BaseSearchStrategy<SeasonPackTorrentProvider> {
    protected readonly strategyName = "SeasonPackSearchStrategy";
    protected readonly freshnessDuration = DEFAULT_INDEX_FRESH_DURATION;
    private readonly providers: SeasonPackTorrentProvider[];

    constructor(
        providers: SeasonPackTorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}:${mediaInfo.season}`;
    }

    protected getProviders(): SeasonPackTorrentProvider[] {
        return this.providers;
    }

    protected async fetchFromProvider(
        provider: SeasonPackTorrentProvider,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return provider.fetchSeasonPackTorrents(mediaInfo);
    }
}

export class EpisodeSearchStrategy extends BaseSearchStrategy<EpisodeTorrentProvider> {
    protected readonly strategyName = "EpisodeSearchStrategy";
    protected readonly freshnessDuration = EPISODE_INDEX_FRESH_DURATION;
    private readonly providers: EpisodeTorrentProvider[];

    constructor(
        providers: EpisodeTorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}:${mediaInfo.season}:${mediaInfo.episode}`;
    }

    protected getProviders(): EpisodeTorrentProvider[] {
        return this.providers;
    }

    protected async fetchFromProvider(
        provider: EpisodeTorrentProvider,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        return provider.fetchEpisodeTorrents(mediaInfo);
    }
}
