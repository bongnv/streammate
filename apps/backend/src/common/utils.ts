import { ContentType, MediaInfo } from "../model/media-info";
import { AppError } from "./error";

export type ParsedMediaInfoRequest =
    | {
          source: "imdb";
          mediaInfo: MediaInfo;
      }
    | {
          source: "tmdb";
          contentType: ContentType;
          tmdbId: number;
          season: string;
          episode: string;
          originalId: string;
      };

export function padZero(n: number, digits: number): string {
    return n.toString().padStart(digits, "0");
}

export function safeParseInt(val: string): number {
    if (val === "NaN") {
        return 0;
    }

    try {
        return parseInt(val, 10);
    } catch (e) {
        console.info(`Failed to parse ${val} due to`, e);
        return 0;
    }
}

export function parseBytes(value: string): number {
    let input = value.replaceAll(/[\s,]/g, "").toLowerCase();
    let multiplier = 1;
    if (input.endsWith("gb")) {
        input = input.replace("gb", "");
        multiplier = 1 << 30;
    } else if (input.endsWith("mb")) {
        input = input.replace("mb", "");
        multiplier = 1 << 20;
    } else if (input.endsWith("kb")) {
        input = input.replace("kb", "");
        multiplier = 1 << 10;
    }

    return Math.floor(parseFloat(input) * multiplier);
}

export function parseImdbId(imdbCode: string): number {
    if (!imdbCode.startsWith("tt")) {
        throw new AppError(400, `invalid imdbCode: ${imdbCode}`);
    }

    return parseInt(imdbCode.substring(2), 10);
}

export function formatFileSize(filesize: number): string {
    if (filesize < 1 << 20) {
        return `${(filesize / (1 << 10)).toFixed(2)}KB`;
    } else if (filesize < 1 << 30) {
        return `${(filesize / (1 << 20)).toFixed(2)}MB`;
    } else {
        return `${(filesize / (1 << 30)).toFixed(2)}GB`;
    }
}

export function parseMediaInfo(
    contentType: ContentType,
    imdbCodeFile: string,
): MediaInfo {
    switch (contentType) {
        case ContentType.MOVIE:
            return new MediaInfo({
                contentType,
                imdbCode: imdbCodeFile.replaceAll(".json", ""),
            });
        case ContentType.SERIES: {
            const match = imdbCodeFile.match(/^(tt\d+):(\d+):(\d+)\.json$/);
            if (match) {
                return new MediaInfo({
                    contentType,
                    imdbCode: match[1],
                    season: match[2],
                    episode: match[3],
                });
            } else {
                console.debug(`Path doesn't match ${imdbCodeFile}`);
            }
        }
    }
    throw new AppError(400, "invalid imdbCode");
}

export function parseMediaInfoRequest(
    contentType: ContentType,
    mediaIdFile: string,
): ParsedMediaInfoRequest {
    if (!mediaIdFile.endsWith(".json")) {
        throw new AppError(400, "invalid mediaId");
    }

    const mediaId = mediaIdFile.slice(0, -".json".length);
    const imdbRequest = parseImdbMediaInfoRequest(contentType, mediaId);
    if (imdbRequest) {
        return imdbRequest;
    }

    const tmdbRequest = parseTmdbMediaInfoRequest(contentType, mediaId);
    if (tmdbRequest) {
        return tmdbRequest;
    }

    throw new AppError(400, "invalid mediaId");
}

function parseImdbMediaInfoRequest(
    contentType: ContentType,
    mediaId: string,
): ParsedMediaInfoRequest | undefined {
    if (contentType === ContentType.MOVIE && /^tt\d+$/.test(mediaId)) {
        return {
            source: "imdb",
            mediaInfo: new MediaInfo({ contentType, imdbCode: mediaId }),
        };
    }

    const seriesMatch = mediaId.match(/^(tt\d+):(\d+):(\d+)$/);
    if (contentType === ContentType.SERIES && seriesMatch) {
        return {
            source: "imdb",
            mediaInfo: new MediaInfo({
                contentType,
                imdbCode: seriesMatch[1],
                season: seriesMatch[2],
                episode: seriesMatch[3],
            }),
        };
    }

    return undefined;
}

function parseTmdbMediaInfoRequest(
    contentType: ContentType,
    mediaId: string,
): ParsedMediaInfoRequest | undefined {
    const tmdbPrefixMatch = mediaId.match(/^tmdb(:?)(.+)$/i);
    if (!tmdbPrefixMatch) {
        return undefined;
    }

    const hasSeparator = tmdbPrefixMatch[1] === ":";
    const payload = tmdbPrefixMatch[2];
    if (!hasSeparator && !/^\d+(?::\d+:\d+)?$/.test(payload)) {
        return undefined;
    }

    const parts = payload.split(":");
    const typeHint = parseTmdbTypeHint(parts[0]);
    const expectedPartCount = getExpectedTmdbPartCount(
        contentType,
        Boolean(typeHint),
    );
    if (parts.length !== expectedPartCount) {
        return undefined;
    }

    const idPart = typeHint ? parts[1] : parts[0];
    const seasonPart = parts[typeHint ? 2 : 1];
    const episodePart = parts[typeHint ? 3 : 2];

    if (!idPart || !/^\d+$/.test(idPart)) {
        return undefined;
    }

    if (typeHint && typeHint !== contentType) {
        return undefined;
    }

    const tmdbId = parseInt(idPart, 10);
    if (tmdbId <= 0) {
        return undefined;
    }

    if (contentType === ContentType.MOVIE) {
        if (seasonPart || episodePart) {
            return undefined;
        }

        return {
            source: "tmdb",
            contentType,
            tmdbId,
            season: "0",
            episode: "0",
            originalId: mediaId,
        };
    }

    if (!seasonPart || !episodePart) {
        return undefined;
    }

    if (!/^\d+$/.test(seasonPart) || !/^\d+$/.test(episodePart)) {
        return undefined;
    }

    return {
        source: "tmdb",
        contentType,
        tmdbId,
        season: seasonPart,
        episode: episodePart,
        originalId: mediaId,
    };
}

function getExpectedTmdbPartCount(
    contentType: ContentType,
    hasTypeHint: boolean,
): number {
    if (contentType === ContentType.MOVIE) {
        return hasTypeHint ? 2 : 1;
    }

    return hasTypeHint ? 4 : 3;
}

function parseTmdbTypeHint(value: string): ContentType | undefined {
    switch (value.toLowerCase()) {
        case "movie":
            return ContentType.MOVIE;
        case "tv":
        case "series":
            return ContentType.SERIES;
        default:
            return undefined;
    }
}
