import { parseImdbId } from "../common/utils";

export enum ContentType {
    MOVIE = "movie",
    SERIES = "series",
}

export class MediaInfo {
    public readonly contentType: ContentType;
    public readonly imdbCode: string;
    public readonly imdbId: number;
    public readonly season: number;
    public readonly episode: number;

    constructor({
        contentType,
        imdbCode,
        season = "0",
        episode = "0",
    }: {
        contentType: ContentType;
        imdbCode: string;
        season?: string;
        episode?: string;
    }) {
        this.contentType = contentType;
        this.imdbCode = imdbCode;
        this.imdbId = parseImdbId(imdbCode);
        this.season = parseInt(season);
        this.episode = parseInt(episode);
    }
}

export type MediaMetaInfo = {
    mediaInfo: MediaInfo;
    name: string;
    fromYear: number;
    toYear: number;
};
