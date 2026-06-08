import { ContentType, MediaInfo } from "../model/media-info";
import { AppError } from "./error";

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
