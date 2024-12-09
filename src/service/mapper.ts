import { basename } from "path";

import {
    TorrentSource,
    VideoCodec,
    VideoColor,
} from "../model/enriched-torrent";
import { ContentType } from "../model/media-info";
import { StreamInfo } from "../model/stream";
import { GetStreamsResponse, StreamBehaviorHints, StreamItem } from "./types";
import {
    TITLE_FIRST_LENGTH,
    TITLE_LAST_LENGTH,
    TITLE_MAX_LENGTH,
} from "../common/constants";

export function toGetStreamsResponse(
    baseUrl: string,
    streams: StreamInfo[],
): GetStreamsResponse {
    return {
        streams: streams.map((stream) => toStreamResponseItem(baseUrl, stream)),
    };
}

function toStreamResponseItem(baseUrl: string, stream: StreamInfo): StreamItem {
    return {
        url: toStreamUrl(baseUrl, stream),
        name: toStreamName(stream),
        title: toStreamTitle(stream),
        behaviorHints: stream.cachedFile ? toBehaviorHints(stream) : undefined,
    };
}

function toStreamTitle(stream: StreamInfo): string {
    const sourceText = getSourceText(stream.metadata.source);
    const sourceRendered = sourceText ? " | " + sourceText : "";
    const codecText = getVideoCodecText(stream.metadata.videoCodec);
    const codecRendered = codecText ? " | " + codecText : "";
    const seedsRendered = stream.cachedFile ? "" : ` | ${stream.seeds}`;
    const fileSizeText = getFileSize(
        stream.cachedFile ? stream.cachedFile.size : stream.size,
    );
    const streamRawTitle = stream.cachedFile
        ? stream.cachedFile.name
        : stream.name;
    const streamTitle =
        streamRawTitle.length <= TITLE_MAX_LENGTH
            ? streamRawTitle
            : `${streamRawTitle.substring(0, TITLE_FIRST_LENGTH)}...${streamRawTitle.substring(streamRawTitle.length - TITLE_LAST_LENGTH)}`;
    if (stream.cachedFile) {
        return `${streamTitle}\n${fileSizeText}${seedsRendered}${sourceRendered}${codecRendered}`;
    } else {
        return `${streamTitle}\n${fileSizeText}${seedsRendered}${sourceRendered}${codecRendered}`;
    }
}

function getFileSize(filesize: number): string {
    if (filesize < 1 << 20) {
        return `${(filesize / (1 << 10)).toFixed(2)}KB`;
    } else if (filesize < 1 << 30) {
        return `${(filesize / (1 << 20)).toFixed(2)}MB`;
    } else {
        return `${(filesize / (1 << 30)).toFixed(2)}GB`;
    }
}

function toBehaviorHints(stream: StreamInfo): StreamBehaviorHints | undefined {
    if (!stream.cachedFile) {
        return undefined;
    }

    return {
        bingeGroup: `silverscreen${stream.mediaInfo.contentType == ContentType.SERIES ? `|${stream.hash}` : ""}`,
        filename: basename(stream.cachedFile.name),
        videoSize: stream.cachedFile.size,
    };
}

function toStreamName(stream: StreamInfo): string {
    const videoColorText = getColorName(stream.metadata.color);
    const resolutionText = getResolutionName(stream.metadata.resolution);
    return `[${stream.cachedFile ? "⚡" : "⌛"}]${resolutionText ? " " + resolutionText : ""}${videoColorText ? " " + videoColorText : ""}`;
}

function getResolutionName(resolution: number): string | undefined {
    switch (resolution) {
        case 2160:
            return "4K";
        case 0:
            return undefined;
        default:
            return `${resolution}p`;
    }
}

function getSourceText(source: TorrentSource): string | undefined {
    switch (source) {
        case TorrentSource.BLURAY:
            return "Blu-ray";
        case TorrentSource.WEB:
            return "Web";
        case TorrentSource.DVD:
            return "DVD";
    }
}

function getColorName(videoColor: VideoColor): string | undefined {
    switch (videoColor) {
        case VideoColor.HDR:
            return "HDR";
        case VideoColor.DV:
            return "DV";
    }
}

function getVideoCodecText(videoCodec: VideoCodec): string | undefined {
    switch (videoCodec) {
        case VideoCodec.X265:
            return "x265";
        case VideoCodec.X264:
            return "x264";
        default:
            return undefined;
    }
}

function toStreamUrl(originalUrl: string, stream: StreamInfo): string {
    const streamPath = `/download/${stream.hash}/${stream.mediaInfo.season}:${stream.mediaInfo.episode}`;
    return originalUrl + streamPath;
}
