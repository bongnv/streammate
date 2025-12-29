import { IndexService } from "../../src/service/index-service";
import { TorrentService } from "../../src/service/torrent-service";
import { IndexedTorrentRepository } from "../../src/service/repository";
import { IndexedImdbRepository } from "../../src/service/repository";
import { mockMediaInfo } from "./test-utils";
import { IndexedTorrent } from "../../src/model/indexed-torrent";

describe("IndexService", () => {
    let mockTorrentService: jest.Mocked<TorrentService>;
    let mockTorrentRepository: jest.Mocked<IndexedTorrentRepository>;
    let mockImdbRepository: jest.Mocked<IndexedImdbRepository>;
    let indexService: IndexService;

    beforeEach(() => {
        jest.clearAllMocks();

        mockTorrentService = {
            fetchMovieTorrents: jest.fn(),
            fetchCompleteSeriesTorrents: jest.fn(),
            fetchSeasonPackTorrents: jest.fn(),
            fetchEpisodeTorrents: jest.fn(),
        } as unknown as jest.Mocked<TorrentService>;

        mockTorrentRepository = {
            findByHash: jest.fn(),
            findByImdbId: jest.fn(),
            findByHashes: jest.fn(),
            upsert: jest.fn(),
            bulkWrite: jest.fn(),
        } as unknown as jest.Mocked<IndexedTorrentRepository>;

        mockImdbRepository = {
            getLastIndexedAt: jest.fn(),
            markIndexed: jest.fn(),
        } as unknown as jest.Mocked<IndexedImdbRepository>;

        indexService = new IndexService({
            torrentService: mockTorrentService,
            torrentRepository: mockTorrentRepository,
            imdbRepository: mockImdbRepository,
        });
    });

    describe("getIndexedTorrent", () => {
        test("should return indexed torrent by hash", async () => {
            const hash = "abcdef123456";
            const indexedTorrent: IndexedTorrent = {
                _id: hash,
                name: "Test Torrent",
                size: 1000,
                seeders: 10,
                imdbId: 12345,
                updatedAt: new Date(),
            };

            mockTorrentRepository.findByHash.mockResolvedValue(indexedTorrent);

            const result = await indexService.getIndexedTorrent(hash);

            expect(result).toEqual(indexedTorrent);
            expect(mockTorrentRepository.findByHash).toHaveBeenCalledWith(hash);
        });

        test("should return null if torrent not found", async () => {
            const hash = "nonexistent";

            mockTorrentRepository.findByHash.mockResolvedValue(null);

            const result = await indexService.getIndexedTorrent(hash);

            expect(result).toBeNull();
        });
    });

    describe("indexTorrent", () => {
        test("should upsert single torrent", async () => {
            const torrent: IndexedTorrent = {
                _id: "hash123",
                name: "Test Torrent",
                size: 1000,
                seeders: 15,
                imdbId: 12345,
                updatedAt: new Date(),
            };

            await indexService.indexTorrent(torrent);

            expect(mockTorrentRepository.upsert).toHaveBeenCalledWith(torrent);
        });
    });

    describe("getCandidates", () => {
        test("should return candidates for movie with fresh data", async () => {
            const mediaInfo = mockMediaInfo();

            const indexedTorrents: IndexedTorrent[] = [
                {
                    _id: "hash1",
                    name: "Movie 1080p",
                    size: 5000,
                    seeders: 50,
                    imdbId: mediaInfo.imdbId,
                    updatedAt: new Date(),
                },
            ];

            const freshDate = new Date(Date.now() - 3600000); // 1 hour ago (fresh)

            mockImdbRepository.getLastIndexedAt.mockResolvedValue(freshDate);
            mockTorrentRepository.findByImdbId.mockResolvedValue(
                indexedTorrents,
            );

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.isDataFresh).toBe(true);
            expect(result.candidates).toHaveLength(1);
            expect(result.candidates[0].hash).toBe("hash1");
        });

        test("should return candidates for movie with stale data", async () => {
            const mediaInfo = mockMediaInfo();

            const indexedTorrents: IndexedTorrent[] = [
                {
                    _id: "hash1",
                    name: "Old Movie",
                    size: 5000,
                    seeders: 10,
                    imdbId: mediaInfo.imdbId,
                    updatedAt: new Date(),
                },
            ];

            const staleDate = new Date(Date.now() - 86400000 * 30); // 30 days ago (stale)

            mockImdbRepository.getLastIndexedAt.mockResolvedValue(staleDate);
            mockTorrentRepository.findByImdbId.mockResolvedValue(
                indexedTorrents,
            );

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.isDataFresh).toBe(false);
            expect(result.candidates).toHaveLength(1);
        });

        test("should queue indexing for first-time movie request", async () => {
            const mediaInfo = mockMediaInfo();

            const indexedTorrents: IndexedTorrent[] = [];

            mockImdbRepository.getLastIndexedAt.mockResolvedValue(undefined);
            mockTorrentRepository.findByImdbId
                .mockResolvedValueOnce(indexedTorrents) // First call during queue wait
                .mockResolvedValueOnce(indexedTorrents); // Second call after queue job completes

            mockTorrentService.fetchMovieTorrents.mockResolvedValue([]);
            mockTorrentRepository.findByHashes.mockResolvedValue([]); // Mock for queue handler
            mockTorrentRepository.bulkWrite.mockResolvedValue(); // Mock for queue handler

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.isDataFresh).toBe(false);
            expect(result.candidates).toHaveLength(0);
        });

        test("should return empty candidates when no torrents found", async () => {
            const mediaInfo = mockMediaInfo();

            mockImdbRepository.getLastIndexedAt.mockResolvedValue(new Date());
            mockTorrentRepository.findByImdbId.mockResolvedValue([]);

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.candidates).toHaveLength(0);
            expect(result.isDataFresh).toBe(true);
        });

        test("should return candidates with metadata enrichment", async () => {
            const mediaInfo = mockMediaInfo();

            const indexedTorrents: IndexedTorrent[] = [
                {
                    _id: "hash123abc",
                    name: "Movie.2024.1080p.BluRay.x264",
                    size: 8500,
                    seeders: 75,
                    imdbId: mediaInfo.imdbId,
                    updatedAt: new Date(),
                },
            ];

            const freshDate = new Date(Date.now() - 1800000);

            mockImdbRepository.getLastIndexedAt.mockResolvedValue(freshDate);
            mockTorrentRepository.findByImdbId.mockResolvedValue(
                indexedTorrents,
            );

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.candidates).toHaveLength(1);
            expect(result.candidates[0]).toHaveProperty("metadata");
            expect(result.candidates[0]).toHaveProperty("mediaInfo");
            expect(result.candidates[0].hash).toBe("hash123abc");
            expect(result.candidates[0].name).toBe(
                "Movie.2024.1080p.BluRay.x264",
            );
        });
    });
});
