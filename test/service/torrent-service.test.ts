import { TorrentProvider } from "../../src/provider/types";
import { TorrentService } from "../../src/service/torrent-service";
import { EnrichedTorrent, VideoColor } from "../../src/model/enriched-torrent";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";

const mockProvider: TorrentProvider = {
    async fetchTorrents(): Promise<EnrichedTorrent[]> {
        return [
            mockEnrichedTorrent({
                name: "Mad Max Fury Road 2015 2160P",
                size: 10 * (1 << 30),
                seeds: 8,
            }),
            mockEnrichedTorrent({
                name: "Mad Max Fury Road 2015 2160P DV HDR10Plus",
                size: 7 * (1 << 30),
                seeds: 11,
            }),
            mockEnrichedTorrent({
                hash: "another hash",
                name: "Mad Max Fury Road 2015 2160P DV HDR10Plus",
                size: 7 * (1 << 20),
                seeds: 11,
            }),
        ];
    },
};

test("should filters and merge torrents", async () => {
    const torrentService = new TorrentService([mockProvider]);
    const torrents = await torrentService.fetchTorrents(mockMediaInfo());
    expect(torrents).toHaveLength(1);
    const torrent = torrents[0];
    expect(torrent.size).toBe(10 * (1 << 30));
    expect(torrent.seeds).toBe(11);
    expect(torrent.metadata.color).toBe(VideoColor.DV);
});
