import { TorBoxService } from "../../src/service/torbox";
import { IndexedTorrentRepository } from "../../src/service/repository";
import { mockEnrichedTorrent } from "./test-utils";
import {
    CACHE_CHECK_BATCH_SIZE,
    MAX_CACHE_CHECK_BATCHES,
} from "../../src/common/constants";

const STREAM_SIZE = 5 * (1 << 30);
const HASH = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const UPPERCASE_HASH = HASH.toUpperCase();

describe("TorBoxService", () => {
    test("adds a torrent hash to TorBox when it is not already cached", async () => {
        const service = new TorBoxService("token");
        const get = jest.fn(async (path: string, options?: unknown) => {
            const params = (options as { params?: { id?: number } } | undefined)
                ?.params;
            if (path === "/torrents/mylist" && params?.id === 42) {
                return jsonResponse({
                    success: true,
                    data: mockTorBoxTorrent({
                        id: 42,
                        hash: HASH,
                        download_state: "downloading",
                    }),
                });
            }

            return jsonResponse({ success: true, data: [] });
        });
        const postForm = jest.fn().mockResolvedValue(
            jsonResponse({
                success: true,
                data: { torrent_id: 42 },
            }),
        );
        (
            service as unknown as {
                torBoxClient: {
                    get: typeof get;
                    postForm: typeof postForm;
                };
            }
        ).torBoxClient = { get, postForm };

        const result = await service.cacheTorrent(UPPERCASE_HASH);

        expect(postForm).toHaveBeenCalledWith("/torrents/createtorrent", {
            magnet: `magnet:?xt=urn:btih:${HASH}`,
            allow_zip: "false",
            seed: "3",
        });
        expect(result).toEqual({
            hash: HASH,
            torrentId: 42,
            name: "Example.Movie.2026.1080p",
            size: STREAM_SIZE,
            downloadState: "downloading",
            downloadFinished: false,
            downloadPresent: false,
            alreadyAdded: false,
        });
    });

    test("returns the existing TorBox torrent without adding it again", async () => {
        const service = new TorBoxService("token");
        const get = jest.fn(async (path: string) => {
            if (path === "/torrents/mylist") {
                return jsonResponse({
                    success: true,
                    data: [
                        mockTorBoxTorrent({
                            id: 7,
                            hash: HASH,
                            download_state: "cached",
                            download_finished: true,
                            download_present: true,
                        }),
                    ],
                });
            }

            return jsonResponse({ success: true, data: [] });
        });
        const postForm = jest.fn();
        (
            service as unknown as {
                torBoxClient: {
                    get: typeof get;
                    postForm: typeof postForm;
                };
            }
        ).torBoxClient = { get, postForm };

        const result = await service.cacheTorrent(HASH);

        expect(postForm).not.toHaveBeenCalled();
        expect(result).toEqual(
            expect.objectContaining({
                hash: HASH,
                torrentId: 7,
                downloadState: "cached",
                downloadFinished: true,
                downloadPresent: true,
                alreadyAdded: true,
            }),
        );
    });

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

        const streams = await service.buildStreams([oldTorrent, recentTorrent]);

        expect(get).toHaveBeenCalledWith(
            "/torrents/checkcached",
            expect.objectContaining({
                params: expect.objectContaining({
                    hash: ["recent", "old"],
                }),
            }),
        );
        expect(torrentRepository.markLastCachedAt).toHaveBeenCalledWith(
            ["recent"],
            expect.any(Date),
        );
        expect(streams).toHaveLength(1);
        expect(streams[0].hash).toBe("recent");
    });

    test("checks one cache batch and returns all cached streams once targets are covered", async () => {
        const service = new TorBoxService("token");
        const torrents = Array.from({ length: 100 }, (_, i) =>
            mockEnrichedTorrent({
                hash: `hash-${i}`,
                name: `Movie 2023 1080p WEB x264 ${i}`,
                size: STREAM_SIZE,
                seeds: 100,
            }),
        );
        const cacheCheckBatches: string[][] = [];
        const get = jest.fn(async (path: string, options?: unknown) => {
            if (path === "/torrents/checkcached") {
                const hashes = (options as { params: { hash: string[] } })
                    .params.hash;
                cacheCheckBatches.push(hashes);
                return jsonResponse({
                    success: true,
                    data: hashes.map((hash, i) => ({
                        hash,
                        files: [
                            {
                                id: i + 1,
                                name: `Movie 2023 1080p WEB x264 ${hash}.mkv`,
                                size: 5 * (1 << 30),
                            },
                        ],
                    })),
                });
            }

            return jsonResponse({ success: true, data: [] });
        });
        (
            service as unknown as {
                torBoxClient: { get: typeof get };
            }
        ).torBoxClient = { get };

        const streams = await service.buildStreams(torrents);

        expect(streams).toHaveLength(CACHE_CHECK_BATCH_SIZE);
        expect(streams.every((stream) => !!stream.cachedFile)).toBe(true);
        expect(cacheCheckBatches).toHaveLength(1);
        expect(cacheCheckBatches[0]).toHaveLength(CACHE_CHECK_BATCH_SIZE);
    });

    test("allocates cached streams across 4k hdr, 4k sdr, and other buckets", async () => {
        const service = new TorBoxService("token");
        const torrents = [
            ...mockTorrents({
                prefix: "hdr",
                count: 25,
                name: "Movie 2023 2160p BluRay DV HDR x265",
            }),
            ...mockTorrents({
                prefix: "sdr",
                count: 25,
                name: "Movie 2023 2160p WEB x264",
            }),
            ...mockTorrents({
                prefix: "other",
                count: 25,
                name: "Movie 2023 1080p WEB x264",
            }),
        ];
        const torrentNames = new Map(
            torrents.map((torrent) => [torrent.hash, torrent.name]),
        );
        const cacheCheckBatches: string[][] = [];
        const get = mockCachedGet(cacheCheckBatches, torrentNames);
        (
            service as unknown as {
                torBoxClient: { get: typeof get };
            }
        ).torBoxClient = { get };

        const streams = await service.buildStreams(torrents);

        expect(cacheCheckBatches).toHaveLength(1);
        expect(countHashesWithPrefix(cacheCheckBatches[0], "hdr")).toBe(20);
        expect(countHashesWithPrefix(cacheCheckBatches[0], "sdr")).toBe(10);
        expect(countHashesWithPrefix(cacheCheckBatches[0], "other")).toBe(10);
        expect(countStreamsWithPrefix(streams, "hdr")).toBe(20);
        expect(countStreamsWithPrefix(streams, "sdr")).toBe(10);
        expect(countStreamsWithPrefix(streams, "other")).toBe(10);
    });

    test("does not check more 4k hdr candidates after hdr slots are filled", async () => {
        const service = new TorBoxService("token");
        const torrents = [
            ...mockTorrents({
                prefix: "hdr",
                count: 40,
                name: "Movie 2023 2160p BluRay DV HDR x265",
            }),
            ...mockTorrents({
                prefix: "sdr",
                count: 25,
                name: "Movie 2023 2160p WEB x264",
            }),
            ...mockTorrents({
                prefix: "other",
                count: 25,
                name: "Movie 2023 1080p WEB x264",
            }),
        ];
        const torrentNames = new Map(
            torrents.map((torrent) => [torrent.hash, torrent.name]),
        );
        const cacheCheckBatches: string[][] = [];
        const get = jest.fn(async (path: string, options?: unknown) => {
            if (path === "/torrents/checkcached") {
                const hashes = (options as { params: { hash: string[] } })
                    .params.hash;
                cacheCheckBatches.push(hashes);

                const cachedHashes =
                    cacheCheckBatches.length == 1
                        ? hashes.filter(
                              (hash) =>
                                  hash.startsWith("hdr") ||
                                  hash.startsWith("other"),
                          )
                        : [];
                return jsonResponse({
                    success: true,
                    data: cachedHashes.map((hash, i) => ({
                        hash,
                        files: [
                            {
                                id: i + 1,
                                name: `${torrentNames.get(hash)}.mkv`,
                                size: STREAM_SIZE,
                            },
                        ],
                    })),
                });
            }

            return jsonResponse({ success: true, data: [] });
        });
        (
            service as unknown as {
                torBoxClient: { get: typeof get };
            }
        ).torBoxClient = { get };

        const streams = await service.buildStreams(torrents);

        expect(streams).toHaveLength(30);
        expect(countStreamsWithPrefix(streams, "hdr")).toBe(20);
        expect(cacheCheckBatches).toHaveLength(MAX_CACHE_CHECK_BATCHES);
        expect(
            cacheCheckBatches[1].some((hash) => hash.startsWith("hdr")),
        ).toBe(false);
        expect(
            cacheCheckBatches[2].some((hash) => hash.startsWith("hdr")),
        ).toBe(false);
    });

    test("allocates unused 4k hdr stream slots to 4k sdr", async () => {
        const service = new TorBoxService("token");
        const torrents = [
            ...mockTorrents({
                prefix: "hdr",
                count: 5,
                name: "Movie 2023 2160p BluRay DV HDR x265",
            }),
            ...mockTorrents({
                prefix: "sdr",
                count: 35,
                name: "Movie 2023 2160p WEB x264",
            }),
            ...mockTorrents({
                prefix: "other",
                count: 20,
                name: "Movie 2023 1080p WEB x264",
            }),
        ];
        const torrentNames = new Map(
            torrents.map((torrent) => [torrent.hash, torrent.name]),
        );
        const cacheCheckBatches: string[][] = [];
        const get = mockCachedGet(cacheCheckBatches, torrentNames);
        (
            service as unknown as {
                torBoxClient: { get: typeof get };
            }
        ).torBoxClient = { get };

        const streams = await service.buildStreams(torrents);

        expect(countStreamsWithPrefix(streams, "hdr")).toBe(5);
        expect(countStreamsWithPrefix(streams, "sdr")).toBe(25);
        expect(countStreamsWithPrefix(streams, "other")).toBe(10);
    });

    test("limits cache checks to three batches", async () => {
        const service = new TorBoxService("token");
        const torrents = mockTorrents({
            prefix: "other",
            count: CACHE_CHECK_BATCH_SIZE * (MAX_CACHE_CHECK_BATCHES + 1),
            name: "Movie 2023 1080p WEB x264",
        });
        const cacheCheckBatches: string[][] = [];
        const get = jest.fn(async (path: string, options?: unknown) => {
            if (path === "/torrents/checkcached") {
                const hashes = (options as { params: { hash: string[] } })
                    .params.hash;
                cacheCheckBatches.push(hashes);
            }

            return jsonResponse({ success: true, data: [] });
        });
        (
            service as unknown as {
                torBoxClient: { get: typeof get };
            }
        ).torBoxClient = { get };

        const streams = await service.buildStreams(torrents);

        expect(streams).toHaveLength(0);
        expect(cacheCheckBatches).toHaveLength(MAX_CACHE_CHECK_BATCHES);
        expect(
            cacheCheckBatches.every(
                (batch) => batch.length == CACHE_CHECK_BATCH_SIZE,
            ),
        ).toBe(true);
    });
});

describe("TorBoxService episode file selection", () => {
    const SEASON_PACK_HASH = "e6d803764d64635c6a5179ed13498ed04ad22b78";

    // Real-world Korean drama season pack: files are tagged with a bare "Exx"
    // (no SxxExx) and the season only appears in the parent folder name.
    function heirsSeasonPackFiles(): {
        id: number;
        name: string;
        size: number;
    }[] {
        const folder =
            "The.Heirs.2013.S01.Korean.1080p.NF.WEBRip.DDP2.0.x265.10bit.HEVC-EmHD";
        return Array.from({ length: 20 }, (_, i) => {
            const ep = String(i + 1).padStart(2, "0");
            const suffix = i + 1 === 20 ? "E20.END" : `E${ep}`;
            return {
                id: i + 1,
                name: `${folder}/The.Heirs.2013.${suffix}.1080p.NF.WEBRip.DDP2.0.x265.10bit.HEVC-EmHD.mkv`,
                size: 1_000_000_000 + i, // roughly equal, distinct sizes
            };
        });
    }

    function buildService(
        files: { id: number; name: string; size: number }[],
    ): {
        service: TorBoxService;
        requestedFileIds: number[];
    } {
        const service = new TorBoxService("token");
        const requestedFileIds: number[] = [];
        const get = jest.fn(async (path: string, options?: unknown) => {
            if (path === "/torrents/mylist") {
                return jsonResponse({
                    success: true,
                    data: [
                        mockTorBoxTorrent({
                            id: 500,
                            hash: SEASON_PACK_HASH,
                            download_state: "cached",
                            download_finished: true,
                            download_present: true,
                            files,
                        }),
                    ],
                });
            }
            if (path === "/torrents/requestdl") {
                const params = (
                    options as { params?: { file_id?: number } } | undefined
                )?.params;
                if (params?.file_id !== undefined) {
                    requestedFileIds.push(params.file_id);
                }
                return jsonResponse({
                    success: true,
                    data: "https://torbox.example/download",
                });
            }
            return jsonResponse({ success: true, data: [] });
        });
        (
            service as unknown as { torBoxClient: { get: typeof get } }
        ).torBoxClient = { get };
        return { service, requestedFileIds };
    }

    test("selects E02 file for a season pack tagged with bare Exx", async () => {
        const files = heirsSeasonPackFiles();
        const { service, requestedFileIds } = buildService(files);

        await service.buildDownloadLink({
            hash: SEASON_PACK_HASH,
            season: 1,
            episode: 2,
        });

        const expected = files.find((f) => f.name.includes(".E02."));
        expect(requestedFileIds).toEqual([expected!.id]);
    });

    test("selects E03 file (not E02) when requesting episode 3", async () => {
        const files = heirsSeasonPackFiles();
        const { service, requestedFileIds } = buildService(files);

        await service.buildDownloadLink({
            hash: SEASON_PACK_HASH,
            season: 1,
            episode: 3,
        });

        const expected = files.find((f) => f.name.includes(".E03."));
        expect(requestedFileIds).toEqual([expected!.id]);
    });

    test("does not confuse E20 with E02", async () => {
        const files = heirsSeasonPackFiles();
        const { service, requestedFileIds } = buildService(files);

        await service.buildDownloadLink({
            hash: SEASON_PACK_HASH,
            season: 1,
            episode: 20,
        });

        const expected = files.find((f) => f.name.includes(".E20."));
        expect(requestedFileIds).toEqual([expected!.id]);
    });

    test("selects correct file for standard SxxExx naming", async () => {
        const files = [
            { id: 1, name: "Show.S01E01.1080p.WEB.mkv", size: 1_000_000_000 },
            { id: 2, name: "Show.S01E02.1080p.WEB.mkv", size: 1_000_000_000 },
            { id: 3, name: "Show.S01E03.1080p.WEB.mkv", size: 1_000_000_000 },
        ];
        const { service, requestedFileIds } = buildService(files);

        await service.buildDownloadLink({
            hash: SEASON_PACK_HASH,
            season: 1,
            episode: 2,
        });

        expect(requestedFileIds).toEqual([2]);
    });

    // Naming-style matrix: each style provides an unambiguous set of files where
    // exactly one corresponds to S01E02. All must resolve to that file.
    const namingStyles: { style: string; files: [number, string][] }[] = [
        {
            style: "SxxExx compact",
            files: [
                [1, "Show.S01E01.1080p.WEB.mkv"],
                [2, "Show.S01E02.1080p.WEB.mkv"],
                [3, "Show.S01E03.1080p.WEB.mkv"],
            ],
        },
        {
            style: "S1E2 short",
            files: [
                [1, "Show S1E1 1080p.mkv"],
                [2, "Show S1E2 1080p.mkv"],
                [3, "Show S1E3 1080p.mkv"],
            ],
        },
        {
            style: "1x02 cross",
            files: [
                [1, "Show 1x01 1080p.mkv"],
                [2, "Show 1x02 1080p.mkv"],
                [3, "Show 1x03 1080p.mkv"],
            ],
        },
        {
            style: "Season/Episode words",
            files: [
                [1, "Show Season 1 Episode 1.mkv"],
                [2, "Show Season 1 Episode 2.mkv"],
                [3, "Show Season 1 Episode 3.mkv"],
            ],
        },
        {
            style: "bare Exx in filename",
            files: [
                [1, "The.Heirs.2013.E01.1080p.mkv"],
                [2, "The.Heirs.2013.E02.1080p.mkv"],
                [3, "The.Heirs.2013.E03.1080p.mkv"],
            ],
        },
        {
            style: "folder Sxx + file Exx",
            files: [
                [1, "The.Heirs.2013.S01/The.Heirs.E01.1080p.mkv"],
                [2, "The.Heirs.2013.S01/The.Heirs.E02.1080p.mkv"],
                [3, "The.Heirs.2013.S01/The.Heirs.E03.1080p.mkv"],
            ],
        },
    ];

    test.each(namingStyles)(
        "resolves S01E02 for naming style: $style",
        async ({ files }) => {
            const cachedFiles = files.map(([id, name]) => ({
                id,
                name,
                size: 1_000_000_000 + id,
            }));
            const { service, requestedFileIds } = buildService(cachedFiles);

            await service.buildDownloadLink({
                hash: SEASON_PACK_HASH,
                season: 1,
                episode: 2,
            });

            expect(requestedFileIds).toEqual([2]);
        },
    );
});

function jsonResponse(body: unknown) {
    return {
        json: jest.fn().mockResolvedValue(body),
    };
}

function mockTorBoxTorrent(
    overrides: Partial<{
        id: number;
        hash: string;
        name: string;
        size: number;
        download_state: string;
        download_finished: boolean;
        download_present: boolean;
        files: { id: number; name: string; size: number }[];
    }> = {},
) {
    return {
        id: 1,
        hash: HASH,
        name: "Example.Movie.2026.1080p",
        size: STREAM_SIZE,
        download_state: "downloading",
        download_finished: false,
        download_present: false,
        files: [],
        ...overrides,
    };
}

function mockTorrents({
    prefix,
    count,
    name,
}: {
    prefix: string;
    count: number;
    name: string;
}) {
    return Array.from({ length: count }, (_, i) =>
        mockEnrichedTorrent({
            hash: `${prefix}-${i}`,
            name: `${name} ${i}`,
            size: STREAM_SIZE,
            seeds: 100,
        }),
    );
}

function mockCachedGet(
    cacheCheckBatches: string[][],
    torrentNames: Map<string, string>,
) {
    return jest.fn(async (path: string, options?: unknown) => {
        if (path === "/torrents/checkcached") {
            const hashes = (options as { params: { hash: string[] } }).params
                .hash;
            cacheCheckBatches.push(hashes);
            return jsonResponse({
                success: true,
                data: hashes.map((hash, i) => ({
                    hash,
                    files: [
                        {
                            id: i + 1,
                            name: `${torrentNames.get(hash)}.mkv`,
                            size: STREAM_SIZE,
                        },
                    ],
                })),
            });
        }

        return jsonResponse({ success: true, data: [] });
    });
}

function countHashesWithPrefix(hashes: string[], prefix: string): number {
    return hashes.filter((hash) => hash.startsWith(prefix)).length;
}

function countStreamsWithPrefix(
    streams: { hash: string }[],
    prefix: string,
): number {
    return streams.filter((stream) => stream.hash.startsWith(prefix)).length;
}
