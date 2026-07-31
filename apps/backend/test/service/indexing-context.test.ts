import { IndexingContext } from "../../src/service/indexing-context";
import {
    ITorrentRepository,
    IImdbRepository,
} from "../../src/service/repository";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";
import {
    DEFAULT_INDEX_FRESH_DURATION,
    EPISODE_INDEX_FRESH_DURATION,
    TORRENT_FRESH_DURATION,
} from "../../src/common/constants";
import { ContentType, MediaInfo } from "../../src/model/media-info";

describe("IndexingContext", () => {
    test("maps last cached timestamps from indexed torrents", () => {
        const torrentRepository = {} as unknown as ITorrentRepository;
        const imdbRepository = {} as unknown as IImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const lastCachedAt = new Date("2026-06-09T00:00:00.000Z");
        const indexedTorrent = {
            _id: "hash1",
            name: "Movie.2024.1080p.WEB.x264",
            size: 200 * 1024 * 1024,
            seeders: 10,
            imdbId: 12345,
            updatedAt: new Date("2026-06-01T00:00:00.000Z"),
            lastCachedAt,
        };

        const result = context.indexedToEnrichedTorrents(
            [indexedTorrent],
            mockMediaInfo(),
        );

        expect(result[0].lastCachedAt).toBe(lastCachedAt);
    });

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
        } as unknown as ITorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IImdbRepository;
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
        } as unknown as ITorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IImdbRepository;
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
        expect(imdbRepository.markIndexed).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    test("isIndexFresh returns false when lastIndexedAt is undefined", () => {
        const context = new IndexingContext(
            {} as unknown as ITorrentRepository,
            {} as unknown as IImdbRepository,
        );
        expect(context.isIndexFresh(undefined, mockMediaInfo())).toBe(false);
    });

    test("isIndexFresh returns true when lastIndexedAt is within default freshness window", () => {
        const context = new IndexingContext(
            {} as unknown as ITorrentRepository,
            {} as unknown as IImdbRepository,
        );
        const recentDate = new Date(
            Date.now() - DEFAULT_INDEX_FRESH_DURATION + 1000,
        );
        expect(context.isIndexFresh(recentDate, mockMediaInfo())).toBe(true);
    });

    test("isIndexFresh returns false when lastIndexedAt is outside default freshness window", () => {
        const context = new IndexingContext(
            {} as unknown as ITorrentRepository,
            {} as unknown as IImdbRepository,
        );
        const staleDate = new Date(
            Date.now() - DEFAULT_INDEX_FRESH_DURATION - 1000,
        );
        expect(context.isIndexFresh(staleDate, mockMediaInfo())).toBe(false);
    });

    test("isIndexFresh uses episode freshness duration for episode media", () => {
        const context = new IndexingContext(
            {} as unknown as ITorrentRepository,
            {} as unknown as IImdbRepository,
        );
        const episodeMedia = new MediaInfo({
            contentType: ContentType.SERIES,
            imdbCode: "tt1234567",
            season: "1",
            episode: "1",
        });
        const recentDate = new Date(
            Date.now() - EPISODE_INDEX_FRESH_DURATION + 1000,
        );
        expect(context.isIndexFresh(recentDate, episodeMedia)).toBe(true);

        const staleDate = new Date(
            Date.now() - EPISODE_INDEX_FRESH_DURATION - 1000,
        );
        expect(context.isIndexFresh(staleDate, episodeMedia)).toBe(false);
    });

    test("skips re-indexing when index is already fresh at execution time", async () => {
        const freshDate = new Date(
            Date.now() - DEFAULT_INDEX_FRESH_DURATION + 60000,
        );
        const existingTorrent = {
            _id: "hash1",
            name: "Movie.2024.1080p.WEB.x264",
            size: 200 * 1024 * 1024,
            seeders: 10,
            imdbId: 12345,
            updatedAt: new Date(),
        };
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([existingTorrent]),
            findByHashes: jest.fn().mockResolvedValue([]),
            bulkWrite: jest.fn(),
        } as unknown as ITorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(freshDate),
            markIndexed: jest.fn(),
        } as unknown as IImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchTorrents = jest.fn();

        await context.queueIndexing("12345", mediaInfo, [], fetchTorrents);

        expect(fetchTorrents).not.toHaveBeenCalled();
        expect(torrentRepository.bulkWrite).not.toHaveBeenCalled();
    });

    test("skips outdated torrent updates for archived torrents", async () => {
        const outdatedAt = new Date(Date.now() - TORRENT_FRESH_DURATION - 1);
        const indexedTorrent = {
            _id: "hash1",
            name: "Movie.2024.1080p.WEB.x264",
            size: 200 * 1024 * 1024,
            seeders: 10,
            imdbId: 0,
            updatedAt: outdatedAt,
        };
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([]),
            findByHashes: jest.fn().mockResolvedValue([]),
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as ITorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchedTorrent = mockEnrichedTorrent({
            name: indexedTorrent.name,
            hash: indexedTorrent._id,
            size: indexedTorrent.size,
            seeds: indexedTorrent.seeders + 1,
        });

        await context.queueIndexing(
            "12345",
            mediaInfo,
            [indexedTorrent],
            async () => [fetchedTorrent],
        );

        expect(torrentRepository.bulkWrite).toHaveBeenCalledWith([]);
        expect(imdbRepository.markIndexed).toHaveBeenCalledWith("12345");
    });

    test("updates outdated torrents when seeders increase", async () => {
        const outdatedAt = new Date(Date.now() - TORRENT_FRESH_DURATION - 1);
        const indexedTorrent = {
            _id: "hash1",
            name: "Movie.2024.1080p.WEB.x264",
            size: 200 * 1024 * 1024,
            seeders: 10,
            imdbId: 12345,
            updatedAt: outdatedAt,
        };
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([]),
            findByHashes: jest.fn().mockResolvedValue([]),
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as ITorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchedTorrent = mockEnrichedTorrent({
            name: indexedTorrent.name,
            hash: indexedTorrent._id,
            size: indexedTorrent.size,
            seeds: indexedTorrent.seeders + 1,
        });

        await context.queueIndexing(
            "12345",
            mediaInfo,
            [indexedTorrent],
            async () => [fetchedTorrent],
        );

        expect(torrentRepository.bulkWrite).toHaveBeenCalledWith([
            expect.objectContaining({
                hash: indexedTorrent._id,
                mutableFields: expect.objectContaining({
                    seeders: indexedTorrent.seeders + 1,
                }),
                insertFields: expect.objectContaining({
                    imdbId: 12345,
                }),
            }),
        ]);
        expect(imdbRepository.markIndexed).toHaveBeenCalledWith("12345");
    });
});
