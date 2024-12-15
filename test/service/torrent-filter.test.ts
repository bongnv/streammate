import { EnrichedTorrent, Metadata } from "../../src/model/enriched-torrent";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { filterTorrents } from "../../src/service/torrent-filter";
import { parseMetadata } from "../../src/service/torrent-parser";

function mockMediaInfo(): MediaInfo {
    return new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt12345",
    });
}

function mockMetadata(): Metadata {
    return parseMetadata(
        "Mad Max Fury Road 2015 2160P DV HDR10Plus Ai Enhanced H265 TrueHD Atmos 7 1 RIFE 4 15 60fps DirtyHip",
    );
}

test("should filter out invalid seeds", () => {
    const torrents: EnrichedTorrent[] = [
        {
            hash: "mock hash",
            name: "mock torrent",
            seeds: 10000,
            size: 1000000000,
            mediaInfo: mockMediaInfo(),
            metadata: mockMetadata(),
        },
        {
            hash: "mock hash 1",
            name: "mock torrent",
            seeds: -1,
            size: 1000000000,
            mediaInfo: mockMediaInfo(),
            metadata: mockMetadata(),
        },
        {
            hash: "mock hash 2",
            name: "mock torrent",
            seeds: 9999,
            size: 1000000000,
            mediaInfo: mockMediaInfo(),
            metadata: mockMetadata(),
        },
    ];
    const results = filterTorrents(torrents);
    expect(results).toHaveLength(1);
});
