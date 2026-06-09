import { EnrichedTorrent } from "../../src/model/enriched-torrent";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { parseMetadata } from "../../src/service/torrent-parser";

export function mockMediaInfo(): MediaInfo {
    return new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt12345",
    });
}

export function mockEnrichedTorrent({
    name,
    hash = "random hash",
    size = 10,
    seeds = 0,
    lastCachedAt,
}: {
    name: string;
    hash?: string;
    size?: number;
    seeds?: number;
    lastCachedAt?: Date;
}): EnrichedTorrent {
    return {
        hash,
        name,
        size,
        seeds,
        lastCachedAt,
        mediaInfo: mockMediaInfo(),
        metadata: parseMetadata(name),
    };
}
