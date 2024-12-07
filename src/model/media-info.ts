import { AppError } from "./error";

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
        this.imdbId = this.parseImdbId(imdbCode);
        this.season = parseInt(season);
        this.episode = parseInt(episode);
    }

    private parseImdbId(imdbCode: string): number {
        if (!imdbCode.startsWith("tt")) {
            throw new AppError(400, `invalid imdbCode: ${imdbCode}`);
        }

        return parseInt(imdbCode.substring(2), 10);
    }
}

export type MediaMetaInfo = {
    mediaInfo: MediaInfo;
    name: string;
    fromYear: number;
    toYear: number;
};
