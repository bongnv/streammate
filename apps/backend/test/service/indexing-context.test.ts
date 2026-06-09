import { IndexingContext } from "../../src/service/indexing-context";
import {
    IndexedImdbRepository,
    IndexedTorrentRepository,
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
        const torrentRepository = {} as IndexedTorrentRepository;
        const imdbRepository = {} as IndexedImdbRepository;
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

    test("reindexes when the queued job sees a stale movie timestamp", async () => {
        const staleLastIndexedAt = new Date(
            Date.now() - DEFAULT_INDEX_FRESH_DURATION - 1,
        );
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([]),
            findByHashes: jest.fn().mockResolvedValue([]),
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(staleLastIndexedAt),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchedTorrent = mockEnrichedTorrent({
            name: "Movie.2024.1080p.WEB.x264",
            hash: "hash1",
            size: 200 * 1024 * 1024,
            seeds: 10,
        });
        const fetchTorrents = jest.fn().mockResolvedValue([fetchedTorrent]);

        const result = await context.queueIndexing(
            "12345",
            mediaInfo,
            [],
            fetchTorrents,
        );

        expect(result).toEqual([fetchedTorrent]);
        expect(fetchTorrents).toHaveBeenCalledTimes(1);
        expect(torrentRepository.bulkWrite).toHaveBeenCalled();
        expect(imdbRepository.markIndexed).toHaveBeenCalledWith("12345");
    });

    test("skips when the queued job sees a fresh movie timestamp", async () => {
        const refreshedLastIndexedAt = new Date();
        const cachedTorrent = {
            _id: "hash1",
            name: "Movie.2024.1080p.WEB.x264",
            size: 200 * 1024 * 1024,
            seeders: 10,
            imdbId: 12345,
            updatedAt: refreshedLastIndexedAt,
        };
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([cachedTorrent]),
            findByHashes: jest.fn(),
            bulkWrite: jest.fn(),
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest
                .fn()
                .mockResolvedValue(refreshedLastIndexedAt),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchTorrents = jest.fn();

        const result = await context.queueIndexing(
            "12345",
            mediaInfo,
            [],
            fetchTorrents,
        );

        expect(fetchTorrents).not.toHaveBeenCalled();
        expect(torrentRepository.findByImdbId).toHaveBeenCalledWith(
            mediaInfo.imdbId,
        );
        expect(torrentRepository.bulkWrite).not.toHaveBeenCalled();
        expect(imdbRepository.markIndexed).not.toHaveBeenCalled();
        expect(result).toHaveLength(1);
        expect(result[0].hash).toBe(cachedTorrent._id);
    });

    test("uses the shorter episode freshness duration", async () => {
        const staleEpisodeLastIndexedAt = new Date(
            Date.now() - EPISODE_INDEX_FRESH_DURATION - 1,
        );
        const torrentRepository = {
            findByImdbId: jest.fn().mockResolvedValue([]),
            findByHashes: jest.fn().mockResolvedValue([]),
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest
                .fn()
                .mockResolvedValue(staleEpisodeLastIndexedAt),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = new MediaInfo({
            contentType: ContentType.SERIES,
            imdbCode: "tt12345",
            season: "1",
            episode: "1",
        });
        const fetchedTorrent = {
            ...mockEnrichedTorrent({
                name: "Show.S01E01.1080p.WEB.x264",
                hash: "hash1",
                size: 200 * 1024 * 1024,
                seeds: 10,
            }),
            mediaInfo,
        };
        const fetchTorrents = jest.fn().mockResolvedValue([fetchedTorrent]);

        await context.queueIndexing("12345:1:1", mediaInfo, [], fetchTorrents);

        expect(fetchTorrents).toHaveBeenCalledTimes(1);
        expect(torrentRepository.bulkWrite).toHaveBeenCalled();
        expect(imdbRepository.markIndexed).toHaveBeenCalledWith("12345:1:1");
    });

    test("skips outdated torrent updates when seeders do not increase", async () => {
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
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
        const context = new IndexingContext(torrentRepository, imdbRepository);
        const mediaInfo = mockMediaInfo();
        const fetchedTorrent = mockEnrichedTorrent({
            name: indexedTorrent.name,
            hash: indexedTorrent._id,
            size: indexedTorrent.size,
            seeds: indexedTorrent.seeders,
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
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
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
        } as unknown as IndexedTorrentRepository;
        const imdbRepository = {
            getLastIndexedAt: jest.fn().mockResolvedValue(undefined),
            markIndexed: jest.fn(),
        } as unknown as IndexedImdbRepository;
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
                updateOne: expect.objectContaining({
                    filter: { _id: indexedTorrent._id },
                    update: expect.objectContaining({
                        $set: expect.objectContaining({
                            seeders: indexedTorrent.seeders + 1,
                        }),
                    }),
                }),
            }),
        ]);
        expect(imdbRepository.markIndexed).toHaveBeenCalledWith("12345");
    });
});
