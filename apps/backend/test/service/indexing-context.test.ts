import { IndexingContext } from "../../src/service/indexing-context";
import {
    IndexedImdbRepository,
    IndexedTorrentRepository,
} from "../../src/service/repository";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";

describe("IndexingContext", () => {
    test("preserves archived hashes when they are fetched for a real IMDb id", async () => {
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([]),
            findByHashes: jest.fn().mockResolvedValue([
                {
                    _id: "hash1",
                    name: "Trash.Release.2024.1080p",
                    size: 200 * 1024 * 1024,
                    seeders: 10,
                    imdbId: 0,
                    updatedAt: new Date("2026-06-01T00:00:00.000Z"),
                },
            ]),
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchedTorrent = mockEnrichedTorrent({
            name: "Trash.Release.2024.1080p",
            hash: "hash1",
            size: 200 * 1024 * 1024,
            seeds: 10,
        });

        await context.queueIndexing("12345", mediaInfo, [], async () => [
            fetchedTorrent,
        ]);

        expect(torrentRepository.bulkWrite).toHaveBeenCalledWith([]);
        expect(imdbRepository.markIndexed).toHaveBeenCalledWith("12345");
    });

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
