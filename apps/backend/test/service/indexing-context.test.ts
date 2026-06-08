import { IndexingContext } from "../../src/service/indexing-context";
import {
    IndexedImdbRepository,
    IndexedTorrentRepository,
} from "../../src/service/repository";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";

describe("IndexingContext", () => {
    test("should return fetched torrents without marking indexed when caching fails", async () => {
        const cacheWriteError = new Error("Too many requests");
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([]),
            findByHashes: jest.fn().mockResolvedValue([]),
            bulkWrite: jest.fn().mockRejectedValue(cacheWriteError),
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
        const warnSpy = jest
            .spyOn(console, "warn")
            .mockImplementation(() => undefined);
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchedTorrent = mockEnrichedTorrent({
            name: "Movie.2024.1080p.WEB.x264",
            hash: "hash1",
            size: 200 * 1024 * 1024,
            seeds: 10,
        });

        const result = await context.queueIndexing(
            "12345",
            mediaInfo,
            [],
            async () => [fetchedTorrent],
        );

        expect(result).toEqual([fetchedTorrent]);
        expect(torrentRepository.bulkWrite).toHaveBeenCalled();
        expect(imdbRepository.markIndexed).not.toHaveBeenCalled();

        warnSpy.mockRestore();
    });
});
