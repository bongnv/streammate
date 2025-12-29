import { Context, Hono } from "hono";
import ejs from "ejs";

import { AppError, TorrentDownloadingError } from "./common/error";
import { AddonService } from "./service/addon";
import { AuthService } from "./service/auth";
import { ContentType } from "./model/media-info";
import { IndexService } from "./service/index-service";
import { TorBoxService } from "./service/torbox";
import { TorrentService } from "./service/torrent-service";
import { MetaSearchProvider } from "./provider/meta-search";
import { TorBoxProvider } from "./provider/torbox";
import { ZileanProvider } from "./provider/zilean";
import { TorrentSearchProvider } from "./provider/types";
import { TPBSearch } from "./provider/tpb-search";
import {
    keywordByEpisode,
    keywordByNameOnly,
    keywordBySeason,
} from "./provider/keyword-generator";
import {
    DOWNLOAD_LINK_CACHE_CONTROL,
    DOWNLOADING_ERROR_URL,
    STREAMS_CACHE_CONTROL,
    SYSTEM_ERROR_URL,
} from "./common/constants";
import { TorrentioProvider } from "./provider/torrentio";
import { TPBProvider } from "./provider/tpb";
import { LimeSearchProvider } from "./provider/lime";
import { TorrentZ9SearchProvider } from "./provider/torrentz9";
import { YTSProvider } from "./provider/yts";
import { AdminService } from "./service/admin-service";
import { StatusCode } from "hono/utils/http-status";
import { parseMediaInfo } from "./common/utils";
import { connectToDatabase } from "./service/db-initialization";
import {
    IndexedImdbRepository,
    IndexedTorrentRepository,
} from "./service/repository";

const app = new Hono();

// Initialize torbox service and search providers
const torBoxService = new TorBoxService(process.env.TORBOX_API_TOKEN || "");
const searchProviders: TorrentSearchProvider[] = [
    new TPBSearch(keywordBySeason),
    new TPBSearch(keywordByEpisode),
    new TPBSearch(keywordByNameOnly),
    new LimeSearchProvider(keywordByNameOnly),
    new LimeSearchProvider(keywordBySeason),
    new LimeSearchProvider(keywordByEpisode),
    new TorrentZ9SearchProvider(keywordByNameOnly),
    new TorrentZ9SearchProvider(keywordBySeason),
    new TorrentZ9SearchProvider(keywordByEpisode),
    torBoxService,
];
const metaSearchProvider = new MetaSearchProvider(searchProviders);

// Initialize torrent providers
const torBoxProvider = new TorBoxProvider(process.env.TORBOX_API_TOKEN || "");
const zileanProvider = new ZileanProvider();
const torrentioProvider = new TorrentioProvider();
const ytsProvider = new YTSProvider();
const tpbProvider = new TPBProvider();

// Movie providers
const movieProviders = [
    torBoxProvider,
    zileanProvider,
    torrentioProvider,
    ytsProvider,
    metaSearchProvider,
];

// Complete series providers
const completeSeriesProviders = [
    torBoxProvider,
    zileanProvider,
    tpbProvider,
    metaSearchProvider,
];

// Season pack providers
const seasonPackProviders = [metaSearchProvider];

// Episode providers
const episodeProviders = [torrentioProvider, metaSearchProvider];

// Initialize services in dependency order
const torrentService = new TorrentService(
    movieProviders,
    completeSeriesProviders,
    seasonPackProviders,
    episodeProviders,
);

const dbPromise = connectToDatabase(
    process.env.DB_CONN_STRING || "",
    process.env.DB_NAME || "",
);
const indexService = new IndexService({
    torrentService,
    torrentRepository: new IndexedTorrentRepository(dbPromise),
    imdbRepository: new IndexedImdbRepository(dbPromise),
});
const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
});
const adminService = new AdminService(indexService);
const authService = new AuthService(process.env.NODE_ENV == "development");
const appBaseUrl = process.env.WEBSITE_HOSTNAME
    ? `https://${process.env.WEBSITE_HOSTNAME}`
    : `http://localhost:${process.env.PORT}`;
const CACHE_CONTROL_HEADER = "Cache-Control";

app.get(
    "/torrents/:hash{[a-f0-9]{40}}/view",
    authService.authenticator(),
    async (ctx: Context) => {
        return ctx.html(
            ejs.renderFile(
                "./views/updateTorrent.ejs",
                await adminService.getTorrent(ctx.req.param("hash")),
            ),
        );
    },
);

app.get(
    "/torrents/:imdbCode{tt[0-9]+}/list",
    authService.authenticator(),
    async (ctx: Context) => {
        return ctx.html(
            ejs.renderFile("./views/listTorrents.ejs", {
                torrents: await adminService.listTorrents(
                    ctx.req.param("imdbCode"),
                ),
            }),
        );
    },
);

app.post(
    "/torrents/:hash{[a-f0-9]{40}}/update",
    authService.authenticator(),
    async (ctx: Context) => {
        const body = await ctx.req.parseBody();
        console.debug(`Updating: `, body);
        await adminService.updateTorrent({
            name: body["name"] as string,
            size: body["size"] as string,
            seeds: body["seeds"] as string,
            imdbCode: body["imdbCode"] as string,
            hash: ctx.req.param("hash"),
        });
        return ctx.redirect("./view");
    },
);

app.get(
    "/:secretKey/manifest.json",
    authService.secretKeyAuthenticator(),
    async (ctx: Context) => {
        return ctx.json(addonService.getManifest());
    },
);

app.get(
    "/:secretKey/stream/:contentType{(movie|series)}/:imdbCodeFile{tt[\\d:]+\\.json}",
    authService.secretKeyAuthenticator(),
    async (ctx: Context) => {
        const { contentType, secretKey, imdbCodeFile } = ctx.req.param();
        const streamsResponse = await addonService.getStreams(
            `${appBaseUrl}/${secretKey}`,
            parseMediaInfo(contentType as ContentType, imdbCodeFile),
        );
        if (streamsResponse.shouldCache) {
            ctx.header(CACHE_CONTROL_HEADER, STREAMS_CACHE_CONTROL);
        }
        return ctx.json(streamsResponse);
    },
);

app.get(
    "/:secretKey/download/:hash{[a-f0-9]{40}}/:seasonAndEpisode{\\d+:\\d+}",
    authService.secretKeyAuthenticator(),
    async (ctx: Context) => {
        if (ctx.req.method == "HEAD") {
            throw new AppError(405, "Not Allowed");
        }

        const { hash, seasonAndEpisode } = ctx.req.param();
        const tokens = seasonAndEpisode.split(":");
        try {
            const downloadLink = await addonService.getDownloadLink({
                hash: hash,
                season: parseInt(tokens[0], 10),
                episode: parseInt(tokens[1], 10),
            });
            ctx.header(CACHE_CONTROL_HEADER, DOWNLOAD_LINK_CACHE_CONTROL);
            return ctx.redirect(downloadLink);
        } catch (e) {
            if (e instanceof TorrentDownloadingError) {
                return ctx.redirect(DOWNLOADING_ERROR_URL);
            } else {
                console.log(`Got error when generating link for ${hash}`, e);
                return ctx.redirect(SYSTEM_ERROR_URL);
            }
        }
    },
);

app.onError(async (err: Error, ctx: Context) => {
    if (err instanceof AppError) {
        return ctx.json(
            {
                message: err.message,
            },
            err.status as StatusCode,
        );
    } else {
        return ctx.json(
            {
                message: err.message,
            },
            500,
        );
    }
});

export default app;
