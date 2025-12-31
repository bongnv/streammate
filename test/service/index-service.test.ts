import { IndexService } from "../../src/service/index-service";
import { mockMediaInfo } from "./test-utils";
import { SearchType } from "../../src/common/types";
import { TorrentSearchStrategy } from "../../src/service/types";
import {
    Metadata,
    VideoColor,
    VideoCodec,
    TorrentSource,
} from "../../src/model/enriched-torrent";

describe("IndexService", () => {
    let mockStrategies: Map<SearchType, TorrentSearchStrategy>;
    let mockMovieStrategy: jest.Mocked<TorrentSearchStrategy>;
    let mockCompleteSeriesStrategy: jest.Mocked<TorrentSearchStrategy>;
    let mockSeasonPackStrategy: jest.Mocked<TorrentSearchStrategy>;
    let mockEpisodeStrategy: jest.Mocked<TorrentSearchStrategy>;
    let indexService: IndexService;

    beforeEach(() => {
        jest.clearAllMocks();

        // Create mock strategies with searchTorrents
        mockMovieStrategy = {
            searchTorrents: jest
                .fn()
                .mockResolvedValue({ candidates: [], isDataFresh: true }),
            getName: jest.fn().mockReturnValue("MovieSearchStrategy"),
        };

        mockCompleteSeriesStrategy = {
            searchTorrents: jest
                .fn()
                .mockResolvedValue({ candidates: [], isDataFresh: true }),
            getName: jest.fn().mockReturnValue("CompleteSeriesSearchStrategy"),
        };

        mockSeasonPackStrategy = {
            searchTorrents: jest
                .fn()
                .mockResolvedValue({ candidates: [], isDataFresh: true }),
            getName: jest.fn().mockReturnValue("SeasonPackSearchStrategy"),
        };

        mockEpisodeStrategy = {
            searchTorrents: jest
                .fn()
                .mockResolvedValue({ candidates: [], isDataFresh: true }),
            getName: jest.fn().mockReturnValue("EpisodeSearchStrategy"),
        };

        mockStrategies = new Map<SearchType, TorrentSearchStrategy>([
            [SearchType.MOVIE, mockMovieStrategy],
            [SearchType.COMPLETE_SERIES, mockCompleteSeriesStrategy],
            [SearchType.SEASON_PACK, mockSeasonPackStrategy],
            [SearchType.EPISODE, mockEpisodeStrategy],
        ]);

        indexService = new IndexService({
            strategies: mockStrategies,
        });
    });

    describe("getCandidates", () => {
        test("should return candidates for movie with fresh data", async () => {
            const mediaInfo = mockMediaInfo();
            const mockMetadata: Metadata = {
                title: "Movie",
                resolution: 1080,
                fromYear: 2024,
                toYear: 2024,
                videoCodec: VideoCodec.X264,
                is3D: false,
                isRemux: false,
                fromSeason: 0,
                toSeason: 0,
                fromEpisode: 0,
                toEpisode: 0,
                color: VideoColor.SDR,
                languages: new Set(),
                source: TorrentSource.BLURAY,
            };

            mockMovieStrategy.searchTorrents.mockResolvedValue({
                candidates: [
                    {
                        hash: "hash1",
                        name: "Movie 1080p",
                        size: 5000,
                        seeds: 50,
                        metadata: mockMetadata,
                        mediaInfo: mediaInfo,
                    },
                ],
                isDataFresh: true,
            });

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.isDataFresh).toBe(true);
            expect(result.candidates).toHaveLength(1);
            expect(result.candidates[0].hash).toBe("hash1");
            expect(mockMovieStrategy.searchTorrents).toHaveBeenCalledWith(
                mediaInfo,
            );
        });

        test("should return candidates for movie with stale data", async () => {
            const mediaInfo = mockMediaInfo();
            const mockMetadata: Metadata = {
                title: "Old Movie",
                resolution: 720,
                fromYear: 2020,
                toYear: 2020,
                videoCodec: VideoCodec.X264,
                is3D: false,
                isRemux: false,
                fromSeason: 0,
                toSeason: 0,
                fromEpisode: 0,
                toEpisode: 0,
                color: VideoColor.SDR,
                languages: new Set(),
                source: TorrentSource.WEB,
            };

            mockMovieStrategy.searchTorrents.mockResolvedValue({
                candidates: [
                    {
                        hash: "hash1",
                        name: "Old Movie",
                        size: 5000,
                        seeds: 10,
                        metadata: mockMetadata,
                        mediaInfo: mediaInfo,
                    },
                ],
                isDataFresh: false,
            });

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.isDataFresh).toBe(false);
            expect(result.candidates).toHaveLength(1);
        });

        test("should queue indexing for first-time movie request", async () => {
            const mediaInfo = mockMediaInfo();

            mockMovieStrategy.searchTorrents.mockResolvedValue({
                candidates: [],
                isDataFresh: false,
            });

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.isDataFresh).toBe(false);
            expect(result.candidates).toHaveLength(0);
        });

        test("should return empty candidates when no torrents found", async () => {
            const mediaInfo = mockMediaInfo();

            mockMovieStrategy.searchTorrents.mockResolvedValue({
                candidates: [],
                isDataFresh: true,
            });

            const result = await indexService.getCandidates(mediaInfo);

            expect(result.candidates).toHaveLength(0);
            expect(result.isDataFresh).toBe(true);
        });

        test("should return candidates with metadata enrichment", async () => {
            const mediaInfo = mockMediaInfo();
            const mockMetadata: Metadata = {
                title: "Movie",
                resolution: 1080,
                fromYear: 2024,
                toYear: 2024,
                videoCodec: VideoCodec.X264,
                is3D: false,
                isRemux: false,
                fromSeason: 0,
                toSeason: 0,
                fromEpisode: 0,
                toEpisode: 0,
                color: VideoColor.SDR,
                languages: new Set(),
                source: TorrentSource.BLURAY,
            };

            mockMovieStrategy.searchTorrents.mockResolvedValue({
                candidates: [
                    {
                        hash: "hash123abc",
                        name: "Movie.2024.1080p.BluRay.x264",
                        size: 8500,
                        seeds: 75,
                        metadata: mockMetadata,
                        mediaInfo: mediaInfo,
                    },
                ],
                isDataFresh: true,
            });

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
