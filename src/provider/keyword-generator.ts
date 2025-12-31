import { padZero } from "../common/utils";
import { ContentType, MediaMetaInfo } from "../model/media-info";
import { SearchType } from "../common/types";

type KeywordFunc = (mediaMetaInfo: MediaMetaInfo) => string;

export type KeywordStrategyMap = Record<SearchType, KeyworkStrategy[]>;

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
 * Creates the default keyword strategy map for different search types.
 * MOVIE and COMPLETE_SERIES use name-based strategies.
 * SEASON_PACK uses season-specific keywords.
 * EPISODE uses episode-specific keywords.
 */
export function createDefaultKeywordStrategyMap(): KeywordStrategyMap {
    return {
        [SearchType.MOVIE]: [keywordByNameAndYear, keywordByNameOnly],
        [SearchType.COMPLETE_SERIES]: [keywordByNameAndYear, keywordByNameOnly],
        [SearchType.SEASON_PACK]: [keywordBySeason],
        [SearchType.EPISODE]: [keywordByEpisode],
    };
}
