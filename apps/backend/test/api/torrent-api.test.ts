import { Hono } from "hono";
import { createTorrentApi } from "../../src/api/torrent-api";
import { AppError } from "../../src/common/error";
import { AdminService, TorrentDto } from "../../src/service/admin-service";
import { AuthService } from "../../src/service/auth";
import { CacheTorrentResult } from "../../src/service/types";

const HASH = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const TORRENT: TorrentDto = {
    hash: HASH,
    name: "Example.Movie.2026.1080p",
    size: 1500,
    seeders: 24,
    imdbCode: "tt1234567",
    archived: false,
    updatedAt: "2026-06-09T00:00:00.000Z",
    lastCachedAt: "2026-06-08T00:00:00.000Z",
};
const CACHE_RESULT: CacheTorrentResult = {
    hash: HASH,
    torrentId: 42,
    name: "Example.Movie.2026.1080p",
    size: 1500,
    downloadState: "downloading",
    downloadFinished: false,
    downloadPresent: false,
    alreadyAdded: false,
};

function createTestApp(adminService: jest.Mocked<AdminService>): Hono {
    const app = new Hono();
    app.use("/api/*", new AuthService().apiAuthenticator());
    app.route("/api/torrents", createTorrentApi(adminService));
    app.onError((err: Error, ctx) => {
        if (err instanceof AppError) {
            ctx.status(err.status as never);
            return ctx.json({ message: err.message });
        }

        ctx.status(500);
        return ctx.json({ message: err.message });
    });
    return app;
}

function authHeaders(): Record<string, string> {
    return {
        Authorization: "Bearer secret",
    };
}

describe("torrent API", () => {
    const originalSecretKeys = process.env.SECRET_KEYS;
    let adminService: jest.Mocked<AdminService>;

    beforeEach(() => {
        process.env.SECRET_KEYS = "secret";
        adminService = {
            getTorrent: jest.fn(),
            listTorrents: jest.fn(),
            createTorrent: jest.fn(),
            updateTorrent: jest.fn(),
            archiveTorrent: jest.fn(),
            cacheTorrent: jest.fn(),
        } as unknown as jest.Mocked<AdminService>;
    });

    afterAll(() => {
        process.env.SECRET_KEYS = originalSecretKeys;
    });

    test("lists torrents by IMDb code", async () => {
        adminService.listTorrents.mockResolvedValue([TORRENT]);
        const app = createTestApp(adminService);

        const response = await app.request("/api/torrents?imdbCode=tt1234567", {
            headers: authHeaders(),
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual([TORRENT]);
        expect(adminService.listTorrents).toHaveBeenCalledWith("tt1234567");
    });

    test("returns 400 when IMDb code query is missing", async () => {
        const app = createTestApp(adminService);

        const response = await app.request("/api/torrents", {
            headers: authHeaders(),
        });

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({
            message: "Missing IMDb code",
        });
    });

    test("gets a torrent by hash", async () => {
        adminService.getTorrent.mockResolvedValue(TORRENT);
        const app = createTestApp(adminService);

        const response = await app.request(`/api/torrents/${HASH}`, {
            headers: authHeaders(),
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(TORRENT);
        expect(adminService.getTorrent).toHaveBeenCalledWith(HASH);
    });

    test("creates a torrent", async () => {
        adminService.createTorrent.mockResolvedValue(TORRENT);
        const app = createTestApp(adminService);
        const payload = {
            hash: HASH,
            name: "Example.Movie.2026.1080p",
            size: 1500,
            seeders: 24,
            imdbCode: "tt1234567",
        };

        const response = await app.request("/api/torrents", {
            method: "POST",
            headers: {
                ...authHeaders(),
                "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
        });

        expect(response.status).toBe(201);
        await expect(response.json()).resolves.toEqual(TORRENT);
        expect(adminService.createTorrent).toHaveBeenCalledWith(payload);
    });

    test("updates a torrent", async () => {
        adminService.updateTorrent.mockResolvedValue(TORRENT);
        const app = createTestApp(adminService);
        const payload = {
            name: "Example.Movie.2026.1080p",
            size: 1500,
            seeders: 24,
            imdbCode: "tt1234567",
        };

        const response = await app.request(`/api/torrents/${HASH}`, {
            method: "PUT",
            headers: {
                ...authHeaders(),
                "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(TORRENT);
        expect(adminService.updateTorrent).toHaveBeenCalledWith(HASH, payload);
    });

    test("archives a torrent", async () => {
        adminService.archiveTorrent.mockResolvedValue({
            ...TORRENT,
            imdbCode: "0",
            archived: true,
        });
        const app = createTestApp(adminService);

        const response = await app.request(`/api/torrents/${HASH}/archive`, {
            method: "POST",
            headers: authHeaders(),
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            ...TORRENT,
            imdbCode: "0",
            archived: true,
        });
        expect(adminService.archiveTorrent).toHaveBeenCalledWith(HASH);
    });

    test("caches a torrent in TorBox by hash", async () => {
        adminService.cacheTorrent.mockResolvedValue(CACHE_RESULT);
        const app = createTestApp(adminService);

        const response = await app.request(`/api/torrents/${HASH}/cache`, {
            method: "POST",
            headers: authHeaders(),
        });

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual(CACHE_RESULT);
        expect(adminService.cacheTorrent).toHaveBeenCalledWith(HASH);
    });

    test("returns 400 for invalid JSON bodies", async () => {
        const app = createTestApp(adminService);

        const response = await app.request("/api/torrents", {
            method: "POST",
            headers: {
                ...authHeaders(),
                "Content-Type": "application/json",
            },
            body: "{",
        });

        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toEqual({
            message: "Invalid JSON body",
        });
    });

    test("requires a bearer token", async () => {
        const app = createTestApp(adminService);

        const response = await app.request("/api/torrents?imdbCode=tt1234567");

        expect(response.status).toBe(401);
    });
});
