import { Context, Hono } from "hono";
import ejs from "ejs";

import { AppError, TorrentDownloadingError } from "./common/error";
import { AddonService } from "./service/addon";
import { AuthService } from "./service/auth";
import { ContentType } from "./model/media-info";
import { IndexService } from "./service/index-service";
import { TorBoxService } from "./service/torbox";
import {
    MovieSearchStrategy,
    CompleteSeriesSearchStrategy,
    SeasonPackSearchStrategy,
    EpisodeSearchStrategy,
} from "./service/search-strategies";
import { IndexingContext } from "./service/indexing-context";
import { MetaSearchProvider } from "./provider/meta-search";
import { createDefaultKeywordStrategyConfig } from "./provider/keyword-generator";
import { TorBoxProvider } from "./provider/torbox";
import { ZileanProvider } from "./provider/zilean";
import { TorrentSearchProvider, TorrentCacheProvider } from "./provider/types";
import { TPBSearch } from "./provider/tpb-search";
import {
    DOWNLOAD_LINK_CACHE_CONTROL,
    DOWNLOADING_ERROR_URL,
    STREAMS_CACHE_CONTROL,
    SYSTEM_ERROR_URL,
} from "./common/constants";
import { TorrentioProvider } from "./provider/torrentio";
import { TPBProvider } from "./provider/tpb";
import { TorrentZ9SearchProvider } from "./provider/torrentz9";
import { YTSProvider } from "./provider/yts";
import { MagnetDBSearchProvider } from "./provider/magnetdb";
import { EztvProvider } from "./provider/eztv";
import { AdminService } from "./service/admin-service";
import { parseMediaInfo } from "./common/utils";
import { connectToDatabase } from "./service/db-initialization";
import {
    IndexedImdbRepository,
    IndexedTorrentRepository,
} from "./service/repository";
import { TPBClient } from "./client/tpb-client";
import { MagnetDBClient } from "./client/magnetdb-client";
import { ScrapingAntClient } from "./client/scrapingant-client";
import { TMDBClient } from "./client/tmdb-client";
import { TMDBCatalogProvider } from "./provider/tmdb-catalog";
import { CatalogService } from "./service/catalog-service";

const app = new Hono();

// Create shared ScrapingAnt client with rate limiting
const scrapingAntClient = new ScrapingAntClient(
    process.env.SCRAPINGANT_API_KEY || "",
);
const tpbClient = new TPBClient(scrapingAntClient);
const magnetDBClient = new MagnetDBClient(scrapingAntClient);
const torBoxService = new TorBoxService(process.env.TORBOX_API_TOKEN || "");
const tmdbClient = new TMDBClient(process.env.TMDB_API_KEY || "");
const searchProviders: TorrentSearchProvider[] = [
    new TPBSearch(tpbClient),
    new TorrentZ9SearchProvider(),
    new MagnetDBSearchProvider(magnetDBClient),
];
const cacheProviders: TorrentCacheProvider[] = [torBoxService];
const metaSearchProvider = new MetaSearchProvider(
    searchProviders,
    cacheProviders,
    createDefaultKeywordStrategyConfig(),
);
const torBoxProvider = new TorBoxProvider(process.env.TORBOX_API_TOKEN || "");
const zileanProvider = new ZileanProvider();
const torrentioProvider = new TorrentioProvider();
const ytsProvider = new YTSProvider();
const tpbProvider = new TPBProvider(tpbClient);
const eztvProvider = new EztvProvider(scrapingAntClient);

// Initialize database and repositories first
const dbPromise = connectToDatabase(
    process.env.DB_CONN_STRING || "",
    process.env.DB_NAME || "",
);
const torrentRepository = new IndexedTorrentRepository(dbPromise);
const imdbRepository = new IndexedImdbRepository(dbPromise);

// Create IndexingContext that will be shared by all strategies
const indexingContext = new IndexingContext(torrentRepository, imdbRepository);

// Initialize search strategies with providers and indexing context
const movieStrategy = new MovieSearchStrategy(
    [
        torBoxProvider,
        zileanProvider,
        torrentioProvider,
        ytsProvider,
        tpbProvider,
        metaSearchProvider,
    ],
    indexingContext,
);

const completeSeriesStrategy = new CompleteSeriesSearchStrategy(
    [
        torBoxProvider,
        zileanProvider,
        eztvProvider,
        tpbProvider,
        metaSearchProvider,
    ],
    indexingContext,
);

const seasonPackStrategy = new SeasonPackSearchStrategy(
    [metaSearchProvider],
    indexingContext,
);

const episodeStrategy = new EpisodeSearchStrategy(
    [torrentioProvider, metaSearchProvider],
    indexingContext,
);

// Initialize services in dependency order
const indexService = new IndexService({
    movieStrategy,
    completeSeriesStrategy,
    seasonPackStrategy,
    episodeStrategy,
});
const tmdbCatalogProvider = new TMDBCatalogProvider(tmdbClient);
const catalogService = new CatalogService(tmdbCatalogProvider);
const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
    catalogService,
});
const adminService = new AdminService(torrentRepository);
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
    "/:secretKey/catalog/:contentType{(movie|series)}/:catalogIdFile{[\\w-]+\\.json}",
    authService.secretKeyAuthenticator(),
    async (ctx: Context) => {
        const { contentType, catalogIdFile } = ctx.req.param();
        const catalogId = catalogIdFile.replace(".json", "");
        const skip = parseInt(ctx.req.query("skip") || "0", 10);

        const metas = await addonService.getCatalog(
            contentType as ContentType,
            catalogId,
            skip,
        );

        ctx.header(CACHE_CONTROL_HEADER, "public, max-age=21600"); // 6 hours
        return ctx.json({ metas });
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
                console.error(`Got error when generating link for ${hash}`, e);
                return ctx.redirect(SYSTEM_ERROR_URL);
            }
        }
    },
);

app.onError(async (err: Error, ctx: Context) => {
    if (err instanceof AppError) {
        ctx.status(err.status as never);
        return ctx.json({
            message: err.message,
        });
    } else {
        ctx.status(500);
        return ctx.json({
            message: err.message,
        });
    }
});

export default app;
