import { TorrentProvider } from "../provider/types";
import { BaseSearchStrategy } from "./base-search-strategy";
import { SearchType } from "../common/types";
import {
    DEFAULT_INDEX_FRESH_DURATION,
    EPISODE_INDEX_FRESH_DURATION,
} from "../common/constants";
import { MediaInfo } from "../model/media-info";
import { IndexingContext } from "./indexing-context";

export class MovieSearchStrategy extends BaseSearchStrategy {
    protected readonly searchType = SearchType.MOVIE;
    protected readonly strategyName = "MovieSearchStrategy";
    protected readonly freshnessDuration = DEFAULT_INDEX_FRESH_DURATION;
    protected readonly providers: TorrentProvider[];

    constructor(
        providers: TorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}`;
    }
}

export class CompleteSeriesSearchStrategy extends BaseSearchStrategy {
    protected readonly searchType = SearchType.COMPLETE_SERIES;
    protected readonly strategyName = "CompleteSeriesSearchStrategy";
    protected readonly freshnessDuration = DEFAULT_INDEX_FRESH_DURATION;
    protected readonly providers: TorrentProvider[];

    constructor(
        providers: TorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}`;
    }
}

export class SeasonPackSearchStrategy extends BaseSearchStrategy {
    protected readonly searchType = SearchType.SEASON_PACK;
    protected readonly strategyName = "SeasonPackSearchStrategy";
    protected readonly freshnessDuration = DEFAULT_INDEX_FRESH_DURATION;
    protected readonly providers: TorrentProvider[];

    constructor(
        providers: TorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}:${mediaInfo.season}`;
    }
}

export class EpisodeSearchStrategy extends BaseSearchStrategy {
    protected readonly searchType = SearchType.EPISODE;
    protected readonly strategyName = "EpisodeSearchStrategy";
    protected readonly freshnessDuration = EPISODE_INDEX_FRESH_DURATION;
    protected readonly providers: TorrentProvider[];

    constructor(
        providers: TorrentProvider[],
        indexingContext: IndexingContext,
    ) {
        super(indexingContext);
        this.providers = providers;
    }

    protected getIndexKey(mediaInfo: MediaInfo): string {
        return `${mediaInfo.imdbId}:${mediaInfo.season}:${mediaInfo.episode}`;
    }
}
