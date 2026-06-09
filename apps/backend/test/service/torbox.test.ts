import { TorBoxService } from "../../src/service/torbox";
import { IndexedTorrentRepository } from "../../src/service/repository";
import { mockEnrichedTorrent } from "./test-utils";

describe("TorBoxService", () => {
    test("marks cache hits after checking torrents", async () => {
        const torrentRepository = {
            markLastCachedAt: jest.fn().mockResolvedValue(undefined),
        } as unknown as IndexedTorrentRepository;
        const service = new TorBoxService("token", torrentRepository);
        const recentTorrent = mockEnrichedTorrent({
            hash: "recent",
            name: "Movie 2023 1080p WEB x264",
            size: 5 * (1 << 30),
            seeds: 2,
            lastCachedAt: new Date("2026-06-09T00:00:00.000Z"),
        });
        const oldTorrent = mockEnrichedTorrent({
            hash: "old",
            name: "Movie 2023 1080p WEB x264",
            size: 5 * (1 << 30),
            seeds: 100,
            lastCachedAt: new Date("2026-01-01T00:00:00.000Z"),
        });
        const get = jest.fn(async (path: string) => {
            if (path === "/torrents/checkcached") {
                return jsonResponse({
                    success: true,
                    data: [
                        {
                            hash: "recent",
                            files: [
                                {
                                    id: 1,
                                    name: "Movie 2023 1080p WEB x264.mkv",
                                    size: 5 * (1 << 30),
                                },
                            ],
                        },
                    ],
                });
            }

            return jsonResponse({ success: true, data: [] });
        });
        (
            service as unknown as {
                torBoxClient: { get: typeof get };
            }
        ).torBoxClient = { get };

        await service.buildStreams([oldTorrent, recentTorrent]);

        expect(get).toHaveBeenCalledWith(
            "/torrents/checkcached",
            expect.objectContaining({
                params: expect.objectContaining({
                    hash: ["old", "recent"],
                }),
            }),
        );
        expect(torrentRepository.markLastCachedAt).toHaveBeenCalledWith(
            ["recent"],
            expect.any(Date),
        );
    });
});

function jsonResponse(body: unknown) {
    return {
        json: jest.fn().mockResolvedValue(body),
    };
}
