import { MovieTorrentProvider } from "../../src/provider/types";
import { TorrentService } from "../../src/service/torrent-service";
import { EnrichedTorrent, VideoColor } from "../../src/model/enriched-torrent";
import { mockEnrichedTorrent, mockMediaInfo } from "./test-utils";
import { FILE_SIZE_MIN, SEEDS_MAX } from "../../src/common/constants";

const mockMovieProvider: MovieTorrentProvider = {
    getName(): string {
        return "MockMovieProvider";
    },
    async fetchMovieTorrents(): Promise<EnrichedTorrent[]> {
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

describe("TorrentService", () => {
    describe("fetchMovieTorrents", () => {
        test("should filter and merge torrents", async () => {
            const torrentService = new TorrentService([mockMovieProvider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());
            expect(torrents).toHaveLength(1);
            const torrent = torrents[0];
            expect(torrent.size).toBe(10 * (1 << 30));
            expect(torrent.seeds).toBe(11);
            expect(torrent.metadata.color).toBe(VideoColor.DV);
        });

        test("should handle multiple providers", async () => {
            const provider1: MovieTorrentProvider = {
                getName(): string {
                    return "Provider1";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "hash1",
                            name: "Movie 2023 1080p",
                            size: 5 * (1 << 30),
                            seeds: 10,
                        }),
                    ];
                },
            };

            const provider2: MovieTorrentProvider = {
                getName(): string {
                    return "Provider2";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "hash2",
                            name: "Movie 2023 2160p",
                            size: 15 * (1 << 30),
                            seeds: 20,
                        }),
                    ];
                },
            };

            const torrentService = new TorrentService([provider1, provider2]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(2);
            expect(torrents[0].hash).toBe("hash1");
            expect(torrents[1].hash).toBe("hash2");
        });

        test("should handle provider errors gracefully", async () => {
            const workingProvider: MovieTorrentProvider = {
                getName(): string {
                    return "WorkingProvider";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            name: "Working Provider Movie 2023",
                            size: 10 * (1 << 30),
                            seeds: 5,
                        }),
                    ];
                },
            };

            const failingProvider: MovieTorrentProvider = {
                getName(): string {
                    return "FailingProvider";
                },
                async fetchMovieTorrents() {
                    throw new Error("Network timeout");
                },
            };

            const consoleSpy = jest
                .spyOn(console, "error")
                .mockImplementation();

            const torrentService = new TorrentService([
                failingProvider,
                workingProvider,
            ]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(1);
            expect(torrents[0].name).toBe("Working Provider Movie 2023");
            expect(consoleSpy).toHaveBeenCalledWith(
                expect.stringContaining("Failed to load torrents from"),
                expect.stringContaining("Network timeout"),
            );

            consoleSpy.mockRestore();
        });

        test("should log provider name when provider fails", async () => {
            class CustomProvider implements MovieTorrentProvider {
                getName(): string {
                    return "CustomProvider";
                }
                async fetchMovieTorrents(): Promise<EnrichedTorrent[]> {
                    throw new Error("Custom error");
                }
            }

            const consoleSpy = jest
                .spyOn(console, "error")
                .mockImplementation();

            const torrentService = new TorrentService([new CustomProvider()]);
            await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(consoleSpy).toHaveBeenCalledWith(
                expect.stringContaining("CustomProvider"),
                expect.stringContaining("Custom error"),
            );

            consoleSpy.mockRestore();
        });

        test("should filter out torrents below minimum size", async () => {
            const provider: MovieTorrentProvider = {
                getName(): string {
                    return "SizeTestProvider";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "small",
                            name: "Small Movie",
                            size: FILE_SIZE_MIN - 1,
                            seeds: 10,
                        }),
                        mockEnrichedTorrent({
                            hash: "large",
                            name: "Large Movie",
                            size: FILE_SIZE_MIN + 1000,
                            seeds: 10,
                        }),
                    ];
                },
            };

            const torrentService = new TorrentService([provider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(1);
            expect(torrents[0].hash).toBe("large");
        });

        test("should return empty array when all providers fail", async () => {
            const failingProvider: MovieTorrentProvider = {
                getName(): string {
                    return "FailingProvider";
                },
                async fetchMovieTorrents() {
                    throw new Error("Connection failed");
                },
            };

            const consoleSpy = jest
                .spyOn(console, "error")
                .mockImplementation();

            const torrentService = new TorrentService([failingProvider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(0);
            consoleSpy.mockRestore();
        });

        test("should return empty array with no providers", async () => {
            const torrentService = new TorrentService([]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(0);
        });
    });

    describe("mergeTorrents", () => {
        test("should merge torrents with same hash, taking max seeds and size", async () => {
            const provider: MovieTorrentProvider = {
                getName(): string {
                    return "MergeTestProvider";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Movie 2023",
                            size: 10 * (1 << 30),
                            seeds: 5,
                        }),
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Movie 2023 Extended",
                            size: 12 * (1 << 30),
                            seeds: 15,
                        }),
                    ];
                },
            };

            const torrentService = new TorrentService([provider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(1);
            expect(torrents[0].hash).toBe("samehash");
            expect(torrents[0].size).toBe(12 * (1 << 30)); // max size
            expect(torrents[0].seeds).toBe(15); // max seeds
            expect(torrents[0].name).toBe("Movie 2023 Extended"); // longer name
        });

        test("should cap seeds at SEEDS_MAX when merging", async () => {
            const provider: MovieTorrentProvider = {
                getName(): string {
                    return "SeedsCapProvider";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Movie",
                            size: 10 * (1 << 30),
                            seeds: SEEDS_MAX - 10,
                        }),
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Movie",
                            size: 10 * (1 << 30),
                            seeds: SEEDS_MAX + 100,
                        }),
                    ];
                },
            };

            const torrentService = new TorrentService([provider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(1);
            expect(torrents[0].seeds).toBe(SEEDS_MAX);
        });

        test("should keep longer name when merging torrents", async () => {
            const provider: MovieTorrentProvider = {
                getName(): string {
                    return "LongerNameProvider";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Short",
                            size: 10 * (1 << 30),
                        }),
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Much Longer Name With More Details",
                            size: 10 * (1 << 30),
                        }),
                    ];
                },
            };

            const torrentService = new TorrentService([provider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(1);
            expect(torrents[0].name).toBe("Much Longer Name With More Details");
        });

        test("should merge metadata from longer name", async () => {
            const provider: MovieTorrentProvider = {
                getName(): string {
                    return "MetadataProvider";
                },
                async fetchMovieTorrents() {
                    return [
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Movie 2023",
                            size: 10 * (1 << 30),
                        }),
                        mockEnrichedTorrent({
                            hash: "samehash",
                            name: "Movie 2023 2160p HDR DV",
                            size: 10 * (1 << 30),
                        }),
                    ];
                },
            };

            const torrentService = new TorrentService([provider]);
            const torrents =
                await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(torrents).toHaveLength(1);
            expect(torrents[0].metadata.resolution).toBe(2160);
            expect(torrents[0].metadata.color).toBe(VideoColor.DV);
        });
    });

    describe("error handling", () => {
        test("should include IMDB code in error message", async () => {
            const failingProvider: MovieTorrentProvider = {
                getName(): string {
                    return "FailingProvider";
                },
                async fetchMovieTorrents() {
                    throw new Error("Provider error");
                },
            };

            const consoleSpy = jest
                .spyOn(console, "error")
                .mockImplementation();
            const mediaInfo = mockMediaInfo();

            const torrentService = new TorrentService([failingProvider]);
            await torrentService.fetchMovieTorrents(mediaInfo);

            expect(consoleSpy).toHaveBeenCalledWith(
                expect.stringContaining(mediaInfo.imdbCode),
                expect.any(String),
            );

            consoleSpy.mockRestore();
        });

        test("should log stack trace at debug level", async () => {
            const failingProvider: MovieTorrentProvider = {
                getName(): string {
                    return "FailingProvider";
                },
                async fetchMovieTorrents() {
                    const error = new Error("Provider error");
                    error.stack =
                        "Error: Provider error\\n    at failingProvider";
                    throw error;
                },
            };

            const consoleErrorSpy = jest
                .spyOn(console, "error")
                .mockImplementation();
            const consoleDebugSpy = jest
                .spyOn(console, "debug")
                .mockImplementation();

            const torrentService = new TorrentService([failingProvider]);
            await torrentService.fetchMovieTorrents(mockMediaInfo());

            expect(consoleDebugSpy).toHaveBeenCalledWith(
                expect.stringContaining("stack trace"),
                expect.stringContaining("Error: Provider error"),
            );

            consoleErrorSpy.mockRestore();
            consoleDebugSpy.mockRestore();
        });
    });
});
