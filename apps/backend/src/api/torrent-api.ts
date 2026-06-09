import { Context, Hono } from "hono";
import { AppError } from "../common/error";
import { AdminService } from "../service/admin-service";

export function createTorrentApi(adminService: AdminService): Hono {
    const api = new Hono();

    api.get("/", async (ctx: Context) => {
        const imdbCode = ctx.req.query("imdbCode");
        if (!imdbCode) {
            throw new AppError(400, "Missing IMDb code");
        }

        return ctx.json(await adminService.listTorrents(imdbCode));
    });

    api.get("/:hash", async (ctx: Context) => {
        return ctx.json(await adminService.getTorrent(getHashParam(ctx)));
    });

    api.post("/", async (ctx: Context) => {
        const torrent = await adminService.createTorrent(
            await parseJsonBody(ctx),
        );
        ctx.status(201);
        return ctx.json(torrent);
    });

    api.put("/:hash", async (ctx: Context) => {
        return ctx.json(
            await adminService.updateTorrent(
                getHashParam(ctx),
                await parseJsonBody(ctx),
            ),
        );
    });

    api.post("/:hash/archive", async (ctx: Context) => {
        return ctx.json(await adminService.archiveTorrent(getHashParam(ctx)));
    });

    api.post("/:hash/cache", async (ctx: Context) => {
        return ctx.json(await adminService.cacheTorrent(getHashParam(ctx)));
    });

    return api;
}

async function parseJsonBody(ctx: Context): Promise<unknown> {
    try {
        return await ctx.req.json();
    } catch {
        throw new AppError(400, "Invalid JSON body");
    }
}

function getHashParam(ctx: Context): string {
    const hash = ctx.req.param("hash");
    if (!hash) {
        throw new AppError(400, "Missing torrent hash");
    }

    return hash;
}
