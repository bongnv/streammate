import { AddonService } from "../../src/service/addon";
import { IndexService } from "../../src/service/index-service";
import { TorrentService } from "../../src/service/torrent-service";
import { DebridService } from "../../src/service/types";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";
import { EnrichedTorrent } from "../../src/model/enriched-torrent";
import { IndexedTorrent } from "../../src/model/indexed-torrent";
import { StreamInfo } from "../../src/model/stream";
import { ContentType } from "../../src/model/media-info";
import { INDEX_FRESH_DURATION } from "../../src/common/constants";
import { parseMetadata } from "../../src/service/torrent-parser";

describe("AddonService", () => {
    let mockIndexService: jest.Mocked<IndexService>;
    let mockDebridService: jest.Mocked<DebridService>;
    let mockTorrentService: jest.Mocked<TorrentService>;
    let addonService: AddonService;

    const createMockIndexedTorrent = (
        hash: string,
        name: string,
        imdbId: number = 12345,
    ): IndexedTorrent => ({
        _id: hash,
        imdbId,
        name,
        size: 5 * (1 << 30),
        seeders: 10,
        updatedAt: new Date(),
    });

    const createMockStreamInfo = (torrent: EnrichedTorrent): StreamInfo => ({
        ...torrent,
        isDownloaded: false,
        cachedFile: {
            id: 1,
            name: "video.mkv",
            size: torrent.size,
        },
    });

    beforeEach(() => {
        mockIndexService = {
            getIndexedTorrents: jest.fn(),
            getLastIndexedAt: jest.fn(),
            markIndexed: jest.fn(),
            indexTorrents: jest.fn(),
        } as unknown as jest.Mocked<IndexService>;

        mockDebridService = {
            buildStreams: jest.fn(),
            buildDownloadLink: jest.fn(),
        };

        mockTorrentService = {
            fetchTorrents: jest.fn(),
        } as unknown as jest.Mocked<TorrentService>;

        addonService = new AddonService({
            indexService: mockIndexService,
            debridService: mockDebridService,
            torrentService: mockTorrentService,
        });
    });

    describe("getManifest", () => {
        test("should return valid manifest", () => {
            const manifest = addonService.getManifest();

            expect(manifest.id).toBe("stremio.addon.streammate");
            expect(manifest.name).toBe("Stream Mate");
            expect(manifest.version).toBe("1.0.0");
            expect(manifest.types).toContain(ContentType.MOVIE);
            expect(manifest.types).toContain(ContentType.SERIES);
            expect(manifest.resources).toHaveLength(1);
            expect(manifest.resources[0].name).toBe("stream");
        });
    });

    describe("getStreams", () => {
        describe("first load scenario", () => {
            test("should fetch fresh torrents and schedule async indexing when no previous index exists", async () => {
                const mediaInfo = mockMediaInfo();
                const freshTorrents = [
                    mockEnrichedTorrent({
                        hash: "fresh1",
                        name: "Fresh Movie 2023 1080p",
                        size: 5 * (1 << 30),
                        seeds: 20,
                    }),
                    mockEnrichedTorrent({
                        hash: "fresh2",
                        name: "Fresh Movie 2023 2160p",
                        size: 10 * (1 << 30),
                        seeds: 30,
                    }),
                ];
                const indexedTorrents: IndexedTorrent[] = [];

                mockIndexService.getLastIndexedAt.mockResolvedValue(undefined);
                mockIndexService.getIndexedTorrents.mockResolvedValue(
                    indexedTorrents,
                );
                mockTorrentService.fetchTorrents.mockResolvedValue(
                    freshTorrents,
                );
                mockIndexService.markIndexed.mockResolvedValue(undefined);
                mockIndexService.indexTorrents.mockResolvedValue(undefined);
                mockDebridService.buildStreams.mockResolvedValue(
                    freshTorrents.map(createMockStreamInfo),
                );

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                expect(mockTorrentService.fetchTorrents).toHaveBeenCalledWith(
                    mediaInfo,
                );
                expect(
                    mockIndexService.getIndexedTorrents,
                ).toHaveBeenCalledWith(mediaInfo.imdbId);
                expect(result.shouldCache).toBe(false);
                expect(result.streams.length).toBeGreaterThan(0);

                // Wait for async indexing to complete
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(mockIndexService.markIndexed).toHaveBeenCalledWith(
                    mediaInfo.imdbId,
                );
                expect(mockIndexService.indexTorrents).toHaveBeenCalledWith(
                    freshTorrents,
                    indexedTorrents,
                );
            });

            test("should combine fresh and indexed torrents on first load", async () => {
                const mediaInfo = mockMediaInfo();
                const freshTorrents = [
                    mockEnrichedTorrent({
                        hash: "fresh1",
                        name: "Fresh Movie 2023 1080p",
                        size: 5 * (1 << 30),
                        seeds: 20,
                    }),
                ];
                const indexedTorrents = [
                    createMockIndexedTorrent(
                        "indexed1",
                        "Indexed Movie 2023 720p",
                    ),
                ];

                mockIndexService.getLastIndexedAt.mockResolvedValue(undefined);
                mockIndexService.getIndexedTorrents.mockResolvedValue(
                    indexedTorrents,
                );
                mockTorrentService.fetchTorrents.mockResolvedValue(
                    freshTorrents,
                );
                mockIndexService.markIndexed.mockResolvedValue(undefined);
                mockIndexService.indexTorrents.mockResolvedValue(undefined);
                mockDebridService.buildStreams.mockResolvedValue([
                    ...freshTorrents.map(createMockStreamInfo),
                    createMockStreamInfo({
                        hash: "indexed1",
                        name: "Indexed Movie 2023 720p",
                        size: 5 * (1 << 30),
                        seeds: 10,
                        mediaInfo,
                        metadata: parseMetadata("Indexed Movie 2023 720p"),
                    }),
                ]);

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                expect(result.streams.length).toBeGreaterThan(0);
                expect(mockDebridService.buildStreams).toHaveBeenCalledWith(
                    expect.arrayContaining([
                        expect.objectContaining({ hash: "fresh1" }),
                        expect.objectContaining({ hash: "indexed1" }),
                    ]),
                );
            });
        });

        describe("fresh data scenario", () => {
            test("should return cached torrents when index is fresh", async () => {
                const mediaInfo = mockMediaInfo();
                const recentDate = new Date(
                    Date.now() - INDEX_FRESH_DURATION / 2,
                );
                const indexedTorrents = [
                    createMockIndexedTorrent(
                        "cached1",
                        "Cached Movie 2023 1080p",
                    ),
                    createMockIndexedTorrent(
                        "cached2",
                        "Cached Movie 2023 2160p",
                    ),
                ];

                mockIndexService.getLastIndexedAt.mockResolvedValue(recentDate);
                mockIndexService.getIndexedTorrents.mockResolvedValue(
                    indexedTorrents,
                );
                mockDebridService.buildStreams.mockResolvedValue(
                    indexedTorrents.map((it) =>
                        createMockStreamInfo({
                            hash: it._id,
                            name: it.name,
                            size: it.size,
                            seeds: it.seeders,
                            mediaInfo,
                            metadata: parseMetadata(it.name),
                        }),
                    ),
                );

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                expect(mockIndexService.getLastIndexedAt).toHaveBeenCalledWith(
                    mediaInfo.imdbId,
                );
                expect(mockTorrentService.fetchTorrents).not.toHaveBeenCalled();
                expect(result.shouldCache).toBe(true);
                expect(result.streams.length).toBeGreaterThan(0);
            });

            test("should not trigger async indexing when data is fresh", async () => {
                const mediaInfo = mockMediaInfo();
                const recentDate = new Date(
                    Date.now() - INDEX_FRESH_DURATION / 2,
                );
                const indexedTorrents = [
                    createMockIndexedTorrent(
                        "cached1",
                        "Cached Movie 2023 1080p",
                    ),
                ];

                mockIndexService.getLastIndexedAt.mockResolvedValue(recentDate);
                mockIndexService.getIndexedTorrents.mockResolvedValue(
                    indexedTorrents,
                );
                mockDebridService.buildStreams.mockResolvedValue([]);

                await addonService.getStreams("http://localhost", mediaInfo);

                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(mockIndexService.markIndexed).not.toHaveBeenCalled();
                expect(mockTorrentService.fetchTorrents).not.toHaveBeenCalled();
            });
        });

        describe("stale data scenario", () => {
            test("should return cached torrents immediately and refresh in background when index is stale", async () => {
                const mediaInfo = mockMediaInfo();
                const staleDate = new Date(
                    Date.now() - INDEX_FRESH_DURATION - 1000,
                );
                const indexedTorrents = [
                    createMockIndexedTorrent(
                        "stale1",
                        "Stale Movie 2023 1080p",
                    ),
                ];
                const freshTorrents = [
                    mockEnrichedTorrent({
                        hash: "fresh1",
                        name: "Fresh Movie 2023 2160p",
                        size: 10 * (1 << 30),
                        seeds: 50,
                    }),
                ];

                mockIndexService.getLastIndexedAt.mockResolvedValue(staleDate);
                mockIndexService.getIndexedTorrents.mockResolvedValue(
                    indexedTorrents,
                );
                mockTorrentService.fetchTorrents.mockResolvedValue(
                    freshTorrents,
                );
                mockIndexService.markIndexed.mockResolvedValue(undefined);
                mockIndexService.indexTorrents.mockResolvedValue(undefined);
                mockDebridService.buildStreams.mockResolvedValue(
                    indexedTorrents.map((it) =>
                        createMockStreamInfo({
                            hash: it._id,
                            name: it.name,
                            size: it.size,
                            seeds: it.seeders,
                            mediaInfo,
                            metadata: parseMetadata(it.name),
                        }),
                    ),
                );

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                // Should return immediately with cached data
                expect(result.shouldCache).toBe(false);
                expect(mockDebridService.buildStreams).toHaveBeenCalledWith(
                    expect.arrayContaining([
                        expect.objectContaining({ hash: "stale1" }),
                    ]),
                );

                // Wait for async indexing to complete
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(mockIndexService.markIndexed).toHaveBeenCalledWith(
                    mediaInfo.imdbId,
                );
                expect(mockTorrentService.fetchTorrents).toHaveBeenCalledWith(
                    mediaInfo,
                );
                expect(mockIndexService.indexTorrents).toHaveBeenCalledWith(
                    freshTorrents,
                    indexedTorrents,
                );
            });
        });

        describe("error handling", () => {
            test("should handle indexing errors gracefully without affecting response", async () => {
                const mediaInfo = mockMediaInfo();
                const freshTorrents = [
                    mockEnrichedTorrent({
                        hash: "fresh1",
                        name: "Fresh Movie 2023 1080p",
                        size: 5 * (1 << 30),
                        seeds: 20,
                    }),
                ];

                mockIndexService.getLastIndexedAt.mockResolvedValue(undefined);
                mockIndexService.getIndexedTorrents.mockResolvedValue([]);
                mockTorrentService.fetchTorrents.mockResolvedValue(
                    freshTorrents,
                );
                mockIndexService.markIndexed.mockResolvedValue(undefined);
                mockIndexService.indexTorrents.mockRejectedValue(
                    new Error("DB connection failed"),
                );
                mockDebridService.buildStreams.mockResolvedValue(
                    freshTorrents.map(createMockStreamInfo),
                );

                const consoleErrorSpy = jest
                    .spyOn(console, "error")
                    .mockImplementation();

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                expect(result.streams.length).toBeGreaterThan(0);

                // Wait for async indexing error
                await new Promise((resolve) => setTimeout(resolve, 10));

                expect(consoleErrorSpy).toHaveBeenCalledWith(
                    expect.stringContaining("Failed to index torrents"),
                    expect.any(Error),
                );

                consoleErrorSpy.mockRestore();
            });

            test("should not cache when there are no streams", async () => {
                const mediaInfo = mockMediaInfo();
                const recentDate = new Date(
                    Date.now() - INDEX_FRESH_DURATION / 2,
                );

                mockIndexService.getLastIndexedAt.mockResolvedValue(recentDate);
                mockIndexService.getIndexedTorrents.mockResolvedValue([]);
                mockDebridService.buildStreams.mockResolvedValue([]);

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                expect(result.shouldCache).toBe(false);
                expect(result.streams).toHaveLength(0);
            });
        });

        describe("filtering and sorting", () => {
            test("should filter torrents and build streams", async () => {
                const mediaInfo = mockMediaInfo();
                const recentDate = new Date(
                    Date.now() - INDEX_FRESH_DURATION / 2,
                );
                const indexedTorrents = [
                    createMockIndexedTorrent(
                        "torrent1",
                        "Movie 2023 1080p BLURAY",
                    ),
                    createMockIndexedTorrent(
                        "torrent2",
                        "Movie 2023 2160p BLURAY",
                    ),
                ];

                mockIndexService.getLastIndexedAt.mockResolvedValue(recentDate);
                mockIndexService.getIndexedTorrents.mockResolvedValue(
                    indexedTorrents,
                );
                mockDebridService.buildStreams.mockResolvedValue(
                    indexedTorrents.map((it) =>
                        createMockStreamInfo({
                            hash: it._id,
                            name: it.name,
                            size: it.size,
                            seeds: it.seeders,
                            mediaInfo,
                            metadata: parseMetadata(it.name),
                        }),
                    ),
                );

                const result = await addonService.getStreams(
                    "http://localhost",
                    mediaInfo,
                );

                expect(mockDebridService.buildStreams).toHaveBeenCalled();
                expect(result.streams.length).toBeGreaterThan(0);
            });
        });
    });

    describe("getDownloadLink", () => {
        test("should call debridService.buildDownloadLink with correct params", async () => {
            const params = {
                hash: "testhash123",
                season: 1,
                episode: 5,
            };
            const expectedUrl = "http://download.link/video.mkv";

            mockDebridService.buildDownloadLink.mockResolvedValue(expectedUrl);

            const result = await addonService.getDownloadLink(params);

            expect(mockDebridService.buildDownloadLink).toHaveBeenCalledWith(
                params,
            );
            expect(result).toBe(expectedUrl);
        });

        test("should handle movie downloads (season 0, episode 0)", async () => {
            const params = {
                hash: "moviehash",
                season: 0,
                episode: 0,
            };
            const expectedUrl = "http://download.link/movie.mkv";

            mockDebridService.buildDownloadLink.mockResolvedValue(expectedUrl);

            const result = await addonService.getDownloadLink(params);

            expect(result).toBe(expectedUrl);
            expect(mockDebridService.buildDownloadLink).toHaveBeenCalledWith(
                expect.objectContaining({
                    hash: "moviehash",
                    season: 0,
                    episode: 0,
                }),
            );
        });
    });

    describe("async indexing sequencing", () => {
        test("should complete indexing before marking as indexed in stale scenario", async () => {
            const mediaInfo = mockMediaInfo();
            const staleDate = new Date(
                Date.now() - INDEX_FRESH_DURATION - 1000,
            );
            const callOrder: string[] = [];

            mockIndexService.getLastIndexedAt.mockResolvedValue(staleDate);
            mockIndexService.getIndexedTorrents.mockResolvedValue([]);
            mockIndexService.markIndexed.mockImplementation(async () => {
                callOrder.push("markIndexed");
            });
            mockTorrentService.fetchTorrents.mockImplementation(async () => {
                callOrder.push("fetchTorrents");
                return [];
            });
            mockIndexService.indexTorrents.mockImplementation(async () => {
                callOrder.push("indexTorrents");
            });
            mockDebridService.buildStreams.mockResolvedValue([]);

            await addonService.getStreams("http://localhost", mediaInfo);

            // Wait for async operations
            await new Promise((resolve) => setTimeout(resolve, 50));

            expect(callOrder).toEqual([
                "fetchTorrents",
                "indexTorrents",
                "markIndexed",
            ]);
        });

        test("should complete indexing before marking as indexed in first load scenario", async () => {
            const mediaInfo = mockMediaInfo();
            const callOrder: string[] = [];
            const freshTorrents = [
                mockEnrichedTorrent({
                    hash: "fresh1",
                    name: "Movie 2023 1080p",
                    size: 5 * (1 << 30),
                    seeds: 20,
                }),
            ];

            mockIndexService.getLastIndexedAt.mockResolvedValue(undefined);
            mockIndexService.getIndexedTorrents.mockResolvedValue([]);
            mockTorrentService.fetchTorrents.mockResolvedValue(freshTorrents);
            mockIndexService.markIndexed.mockImplementation(async () => {
                callOrder.push("markIndexed");
            });
            mockIndexService.indexTorrents.mockImplementation(async () => {
                callOrder.push("indexTorrents");
            });
            mockDebridService.buildStreams.mockResolvedValue(
                freshTorrents.map(createMockStreamInfo),
            );

            await addonService.getStreams("http://localhost", mediaInfo);

            // Wait for async operations
            await new Promise((resolve) => setTimeout(resolve, 50));

            expect(callOrder).toEqual(["indexTorrents", "markIndexed"]);
        });
    });
});
