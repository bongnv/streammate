import { AppError } from "../../src/common/error";
import { IndexedTorrent } from "../../src/model/indexed-torrent";
import { AdminService } from "../../src/service/admin-service";
import { IndexedTorrentRepository } from "../../src/service/repository";
import {
    CacheTorrentResult,
    DebridCacheService,
} from "../../src/service/types";

const HASH = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const UPPERCASE_HASH = HASH.toUpperCase();
const UPDATED_AT = new Date("2026-06-09T00:00:00.000Z");
const LAST_CACHED_AT = new Date("2026-06-08T00:00:00.000Z");

function mockIndexedTorrent(
    overrides: Partial<IndexedTorrent> = {},
): IndexedTorrent {
    return {
        _id: HASH,
        name: "Example.Movie.2026.1080p",
        size: 1500,
        seeders: 24,
        imdbId: 1234567,
        updatedAt: UPDATED_AT,
        ...overrides,
    };
}

describe("AdminService", () => {
    let torrentRepository: jest.Mocked<IndexedTorrentRepository>;
    let adminService: AdminService;

    beforeEach(() => {
        torrentRepository = {
            findByHash: jest.fn(),
            findByImdbId: jest.fn(),
            upsert: jest.fn(),
        } as unknown as jest.Mocked<IndexedTorrentRepository>;
        adminService = new AdminService(torrentRepository);
    });

    describe("getTorrent", () => {
        test("returns a numeric API DTO by hash", async () => {
            torrentRepository.findByHash.mockResolvedValue(
                mockIndexedTorrent(),
            );

            const result = await adminService.getTorrent(UPPERCASE_HASH);

            expect(torrentRepository.findByHash).toHaveBeenCalledWith(HASH);
            expect(result).toEqual({
                hash: HASH,
                name: "Example.Movie.2026.1080p",
                size: 1500,
                seeders: 24,
                imdbCode: "tt1234567",
                archived: false,
                updatedAt: UPDATED_AT.toISOString(),
            });
        });

        test("includes the last cached timestamp when present", async () => {
            torrentRepository.findByHash.mockResolvedValue(
                mockIndexedTorrent({ lastCachedAt: LAST_CACHED_AT }),
            );

            const result = await adminService.getTorrent(HASH);

            expect(result.lastCachedAt).toBe(LAST_CACHED_AT.toISOString());
        });

        test("returns 404 when the torrent is missing", async () => {
            torrentRepository.findByHash.mockResolvedValue(null);

            await expect(adminService.getTorrent(HASH)).rejects.toMatchObject({
                status: 404,
                message: "Torrent not found",
            });
        });
    });

    describe("listTorrents", () => {
        test("returns torrents by IMDb code sorted by seeders descending", async () => {
            torrentRepository.findByImdbId.mockResolvedValue([
                mockIndexedTorrent({ _id: "b".repeat(40), seeders: 2 }),
                mockIndexedTorrent({ _id: "c".repeat(40), seeders: 8 }),
            ]);

            const result = await adminService.listTorrents("tt1234567");

            expect(torrentRepository.findByImdbId).toHaveBeenCalledWith(
                1234567,
            );
            expect(result.map((torrent) => torrent.seeders)).toEqual([8, 2]);
        });

        test("returns archived torrents by invalid IMDb code", async () => {
            torrentRepository.findByImdbId.mockResolvedValue([
                mockIndexedTorrent({ imdbId: 0 }),
            ]);

            const result = await adminService.listTorrents("0");

            expect(torrentRepository.findByImdbId).toHaveBeenCalledWith(0);
            expect(result[0]).toEqual(
                expect.objectContaining({
                    imdbCode: "0",
                    archived: true,
                }),
            );
        });

        test("rejects invalid IMDb codes", async () => {
            await expect(
                adminService.listTorrents("1234567"),
            ).rejects.toBeInstanceOf(AppError);
        });
    });

    describe("createTorrent", () => {
        test("validates input and upserts a normalized torrent", async () => {
            const result = await adminService.createTorrent({
                hash: UPPERCASE_HASH,
                name: " Example.Movie.2026.2160p ",
                size: 2048,
                seeders: 9,
                imdbCode: "tt7654321",
            });

            expect(torrentRepository.upsert).toHaveBeenCalledWith(
                expect.objectContaining({
                    _id: HASH,
                    name: "Example.Movie.2026.2160p",
                    size: 2048,
                    seeders: 9,
                    imdbId: 7654321,
                    updatedAt: expect.any(Date),
                }),
            );
            expect(result).toEqual(
                expect.objectContaining({
                    hash: HASH,
                    name: "Example.Movie.2026.2160p",
                    size: 2048,
                    seeders: 9,
                    imdbCode: "tt7654321",
                    archived: false,
                    updatedAt: expect.any(String),
                }),
            );
        });

        test.each([
            ["hash", { hash: "bad" }],
            ["name", { name: "" }],
            ["size", { size: -1 }],
            ["seeders", { seeders: 1.5 }],
            ["imdbCode", { imdbCode: "1234567" }],
        ])("rejects invalid %s", async (_field, override) => {
            await expect(
                adminService.createTorrent({
                    hash: HASH,
                    name: "Example.Movie.2026.1080p",
                    size: 1024,
                    seeders: 4,
                    imdbCode: "tt1234567",
                    ...override,
                }),
            ).rejects.toBeInstanceOf(AppError);
        });
    });

    describe("updateTorrent", () => {
        test("updates an existing torrent using the route hash", async () => {
            torrentRepository.findByHash.mockResolvedValue(
                mockIndexedTorrent(),
            );

            const result = await adminService.updateTorrent(UPPERCASE_HASH, {
                name: "Updated.Movie.2026.1080p",
                size: 4096,
                seeders: 12,
                imdbCode: "tt1234567",
            });

            expect(torrentRepository.findByHash).toHaveBeenCalledWith(HASH);
            expect(torrentRepository.upsert).toHaveBeenCalledWith(
                expect.objectContaining({
                    _id: HASH,
                    name: "Updated.Movie.2026.1080p",
                    size: 4096,
                    seeders: 12,
                    imdbId: 1234567,
                    updatedAt: expect.any(Date),
                }),
            );
            expect(result).toEqual(
                expect.objectContaining({
                    hash: HASH,
                    name: "Updated.Movie.2026.1080p",
                    size: 4096,
                    seeders: 12,
                }),
            );
        });

        test("returns 404 when updating a missing torrent", async () => {
            torrentRepository.findByHash.mockResolvedValue(null);

            await expect(
                adminService.updateTorrent(HASH, {
                    name: "Updated.Movie.2026.1080p",
                    size: 4096,
                    seeders: 12,
                    imdbCode: "tt1234567",
                }),
            ).rejects.toMatchObject({
                status: 404,
                message: "Torrent not found",
            });
            expect(torrentRepository.upsert).not.toHaveBeenCalled();
        });

        test("rejects a mismatched body hash", async () => {
            torrentRepository.findByHash.mockResolvedValue(
                mockIndexedTorrent(),
            );

            await expect(
                adminService.updateTorrent(HASH, {
                    hash: "b".repeat(40),
                    name: "Updated.Movie.2026.1080p",
                    size: 4096,
                    seeders: 12,
                    imdbCode: "tt1234567",
                }),
            ).rejects.toMatchObject({
                status: 400,
                message: "Hash in body does not match route hash",
            });
        });
    });

    describe("archiveTorrent", () => {
        test("moves an existing torrent to the invalid IMDb bucket", async () => {
            torrentRepository.findByHash.mockResolvedValue(
                mockIndexedTorrent(),
            );

            const result = await adminService.archiveTorrent(UPPERCASE_HASH);

            expect(torrentRepository.findByHash).toHaveBeenCalledWith(HASH);
            expect(torrentRepository.upsert).toHaveBeenCalledWith(
                expect.objectContaining({
                    _id: HASH,
                    imdbId: 0,
                    name: "Example.Movie.2026.1080p",
                    size: 1500,
                    seeders: 24,
                    updatedAt: expect.any(Date),
                }),
            );
            expect(result).toEqual(
                expect.objectContaining({
                    hash: HASH,
                    imdbCode: "0",
                    archived: true,
                }),
            );
        });

        test("returns 404 when archiving a missing torrent", async () => {
            torrentRepository.findByHash.mockResolvedValue(null);

            await expect(
                adminService.archiveTorrent(HASH),
            ).rejects.toMatchObject({
                status: 404,
                message: "Torrent not found",
            });
            expect(torrentRepository.upsert).not.toHaveBeenCalled();
        });
    });

    describe("cacheTorrent", () => {
        test("validates the hash and delegates to the debrid cache service", async () => {
            const cacheResult: CacheTorrentResult = {
                hash: HASH,
                torrentId: 42,
                name: "Example.Movie.2026.1080p",
                size: 1500,
                downloadState: "downloading",
                downloadFinished: false,
                downloadPresent: false,
                alreadyAdded: false,
            };
            const debridCacheService: jest.Mocked<DebridCacheService> = {
                cacheTorrent: jest.fn().mockResolvedValue(cacheResult),
            };
            adminService = new AdminService(
                torrentRepository,
                debridCacheService,
            );

            const result = await adminService.cacheTorrent(UPPERCASE_HASH);

            expect(debridCacheService.cacheTorrent).toHaveBeenCalledWith(HASH);
            expect(result).toEqual(cacheResult);
        });

        test("rejects invalid hashes without calling the debrid cache service", async () => {
            const debridCacheService: jest.Mocked<DebridCacheService> = {
                cacheTorrent: jest.fn(),
            };
            adminService = new AdminService(
                torrentRepository,
                debridCacheService,
            );

            await expect(
                adminService.cacheTorrent("bad"),
            ).rejects.toBeInstanceOf(AppError);
            expect(debridCacheService.cacheTorrent).not.toHaveBeenCalled();
        });

        test("returns 503 when no debrid cache service is configured", async () => {
            await expect(adminService.cacheTorrent(HASH)).rejects.toMatchObject(
                {
                    status: 503,
                    message: "Debrid cache service is not configured",
                },
            );
        });
    });
});
