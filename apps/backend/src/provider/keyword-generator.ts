import { padZero } from "../common/utils";
import { ContentType, MediaMetaInfo } from "../model/media-info";

type KeywordFunc = (mediaMetaInfo: MediaMetaInfo) => string;

export class KeyworkStrategy {
    public readonly name: string;
    private readonly generateFunc: KeywordFunc;
    private readonly supportedTypes: Set<ContentType>;

    constructor(
        name: string,
        generateFunc: KeywordFunc,
        supportedTypes: ContentType[] = [ContentType.MOVIE, ContentType.SERIES],
    ) {
        this.name = name;
        this.generateFunc = generateFunc;
        this.supportedTypes = new Set(supportedTypes);
    }

    public generate(mediaMetaInfo: MediaMetaInfo): string {
        return this.generateFunc(mediaMetaInfo);
    }

    public isSupported(contentType: ContentType): boolean {
        return this.supportedTypes.has(contentType);
    }
}

export const keywordBySeason = new KeyworkStrategy(
    "keywordBySeason",
    (mediaMetaInfo: MediaMetaInfo) =>
        `${mediaMetaInfo.name} S${padZero(mediaMetaInfo.mediaInfo.season, 2)}`,
    [ContentType.SERIES],
);

export const keywordByEpisode = new KeyworkStrategy(
    "keywordByEpisode",
    (mediaMetaInfo: MediaMetaInfo) =>
        `${mediaMetaInfo.name} S${padZero(mediaMetaInfo.mediaInfo.season, 2)}E${padZero(mediaMetaInfo.mediaInfo.episode, 2)}`,
    [ContentType.SERIES],
);

export const keywordByNameOnly = new KeyworkStrategy(
    "keywordByNameOnly",
    (mediaMetaInfo: MediaMetaInfo) => mediaMetaInfo.name,
);

export const keywordByNameAndYear = new KeyworkStrategy(
    "keywordByNameAndYear",
    (mediaMetaInfo: MediaMetaInfo) =>
        `${mediaMetaInfo.name} ${mediaMetaInfo.fromYear}`,
);

/**
 * Configuration for keyword strategies used by MetaSearchProvider.
 */
export interface KeywordStrategyConfig {
    movie: KeyworkStrategy[];
    completeSeries: KeyworkStrategy[];
    seasonPack: KeyworkStrategy[];
    episode: KeyworkStrategy[];
}

/**
 * Creates the default keyword strategy configuration.
 * Movie and complete series use name-based strategies.
 * Season packs use season-specific keywords.
 * Episodes use episode-specific keywords.
 */
export function createDefaultKeywordStrategyConfig(): KeywordStrategyConfig {
    return {
        movie: [keywordByNameAndYear, keywordByNameOnly],
        completeSeries: [keywordByNameAndYear, keywordByNameOnly],
        seasonPack: [keywordBySeason],
        episode: [keywordByEpisode],
    };
}
