import { EnrichedTorrent, Metadata } from "../../src/model/enriched-torrent";
import { filterTorrents } from "../../src/service/torrent-filter";
import { parseMetadata } from "../../src/service/torrent-parser";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";

function mockMetadata(): Metadata {
    return parseMetadata(
        "Mad Max Fury Road 2015 2160P DV HDR10Plus Ai Enhanced H265 TrueHD Atmos 7 1 RIFE 4 15 60fps DirtyHip",
    );
}

test("should filter out invalid seeds", () => {
    const torrents: EnrichedTorrent[] = [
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

test("should prefer recently cached torrents in the same quality bucket", () => {
    const cachedAt = new Date("2026-06-09T00:00:00.000Z");
    const cachedTorrent = mockEnrichedTorrent({
        hash: "cached hash",
        name: "Movie 2023 1080p WEB x264",
        size: 5 * (1 << 30),
        seeds: 2,
        lastCachedAt: cachedAt,
    });
    const uncachedTorrent = mockEnrichedTorrent({
        hash: "uncached hash",
        name: "Movie 2023 1080p WEB x264",
        size: 5 * (1 << 30),
        seeds: 100,
    });

    const results = filterTorrents([uncachedTorrent, cachedTorrent]);

    expect(results.map((torrent) => torrent.hash)).toEqual([
        "cached hash",
        "uncached hash",
    ]);
});
