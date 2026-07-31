import { AddonService } from "../../src/service/addon";
import { IndexService } from "../../src/service/index-service";
import { DebridService } from "../../src/service/types";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";
import { EnrichedTorrent } from "../../src/model/enriched-torrent";
import { StreamInfo } from "../../src/model/stream";
import { ContentType } from "../../src/model/media-info";
import { MAX_STREAM_RESULTS } from "../../src/common/constants";

describe("AddonService", () => {
    let mockIndexService: jest.Mocked<IndexService>;
    let mockDebridService: jest.Mocked<DebridService>;
    let addonService: AddonService;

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
            getCandidates: jest.fn(),
        } as unknown as jest.Mocked<IndexService>;

        mockDebridService = {
            buildStreams: jest.fn(),
            buildDownloadLink: jest.fn(),
        };

        addonService = new AddonService({
            indexService: mockIndexService,
            debridService: mockDebridService,
        });
    });

    describe("getManifest", () => {
        test("should return valid manifest with stream only resources", () => {
            const manifest = addonService.getManifest();

            expect(manifest.id).toBe("stremio.addon.streammate");
            expect(manifest.name).toBe("Stream Mate");
            expect(manifest.types).toEqual([
                ContentType.MOVIE,
                ContentType.SERIES,
            ]);
            expect(manifest.resources).toEqual([
                {
                    name: "stream",
                    types: [ContentType.MOVIE, ContentType.SERIES],
                    idPrefixes: ["tt", "tmdb"],
                },
            ]);
            expect(manifest.catalogs).toEqual([]);
            expect(manifest.idPrefixes).toEqual(["tt", "tmdb"]);
        });
    });

    describe("getStreams", () => {
        test("should delegate to indexService and debridService", async () => {
            const mediaInfo = mockMediaInfo();
            const candidates = [
                mockEnrichedTorrent({
                    hash: "torrent1",
                    name: "Movie 2023 1080p",
                    size: 5 * (1 << 30),
                    seeds: 20,
                }),
            ];

            mockIndexService.getCandidates.mockResolvedValue({
                candidates,
                isDataFresh: false,
            });
            mockDebridService.buildStreams.mockResolvedValue(
                candidates.map(createMockStreamInfo),
            );

            const result = await addonService.getStreams(
                "http://localhost",
                mediaInfo,
            );

            expect(mockIndexService.getCandidates).toHaveBeenCalledWith(
                mediaInfo,
            );
            expect(mockDebridService.buildStreams).toHaveBeenCalledWith(
                candidates,
            );
            expect(result.streams).toHaveLength(1);
        });

        test("should not cache when data is stale", async () => {
            const mediaInfo = mockMediaInfo();
            const candidates = [
                mockEnrichedTorrent({
                    hash: "torrent1",
                    name: "Movie 2023 1080p",
                    size: 5 * (1 << 30),
                    seeds: 20,
                }),
            ];

            mockIndexService.getCandidates.mockResolvedValue({
                candidates,
                isDataFresh: false,
            });
            mockDebridService.buildStreams.mockResolvedValue(
                candidates.map(createMockStreamInfo),
            );

            const result = await addonService.getStreams(
                "http://localhost",
                mediaInfo,
            );

            expect(result.shouldCache).toBe(false);
        });

        test("should cache when data is fresh and streams exist", async () => {
            const mediaInfo = mockMediaInfo();
            const candidates = [
                mockEnrichedTorrent({
                    hash: "torrent1",
                    name: "Movie 2023 1080p",
                    size: 5 * (1 << 30),
                    seeds: 20,
                }),
            ];

            mockIndexService.getCandidates.mockResolvedValue({
                candidates,
                isDataFresh: true,
            });
            mockDebridService.buildStreams.mockResolvedValue(
                candidates.map(createMockStreamInfo),
            );

            const result = await addonService.getStreams(
                "http://localhost",
                mediaInfo,
            );

            expect(result.shouldCache).toBe(true);
        });

        test("should not cache when streams are empty even if data is fresh", async () => {
            const mediaInfo = mockMediaInfo();

            mockIndexService.getCandidates.mockResolvedValue({
                candidates: [],
                isDataFresh: true,
            });
            mockDebridService.buildStreams.mockResolvedValue([]);

            const result = await addonService.getStreams(
                "http://localhost",
                mediaInfo,
            );

            expect(result.shouldCache).toBe(false);
            expect(result.streams).toHaveLength(0);
        });

        test("should return all cached stream results after cache lookup", async () => {
            const mediaInfo = mockMediaInfo();
            const candidates = Array.from(
                { length: MAX_STREAM_RESULTS + 5 },
                (_, i) =>
                    mockEnrichedTorrent({
                        hash: `torrent-${i}`,
                        name: `Movie 2023 1080p WEB x264 ${i}`,
                        size: 5 * (1 << 30),
                        seeds: 20,
                    }),
            );

            mockIndexService.getCandidates.mockResolvedValue({
                candidates,
                isDataFresh: true,
            });
            mockDebridService.buildStreams.mockResolvedValue(
                candidates.map(createMockStreamInfo),
            );

            const result = await addonService.getStreams(
                "http://localhost",
                mediaInfo,
            );

            expect(result.streams).toHaveLength(MAX_STREAM_RESULTS + 5);
        });

        test("should only return cached stream results", async () => {
            const mediaInfo = mockMediaInfo();
            const cachedCandidate = mockEnrichedTorrent({
                hash: "cached",
                name: "Movie 2023 1080p WEB x264",
                size: 5 * (1 << 30),
                seeds: 20,
            });
            const uncachedCandidate = mockEnrichedTorrent({
                hash: "uncached",
                name: "Movie 2023 1080p WEB x264",
                size: 5 * (1 << 30),
                seeds: 20,
            });

            mockIndexService.getCandidates.mockResolvedValue({
                candidates: [cachedCandidate, uncachedCandidate],
                isDataFresh: true,
            });
            mockDebridService.buildStreams.mockResolvedValue([
                createMockStreamInfo(cachedCandidate),
                {
                    ...uncachedCandidate,
                    isDownloaded: false,
                },
            ]);

            const result = await addonService.getStreams(
                "http://localhost",
                mediaInfo,
            );

            expect(result.streams).toHaveLength(1);
        });
    });

    describe("getDownloadLink", () => {
        test("should delegate to debridService", async () => {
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
    });
});
