import { Context, Hono } from "hono";

import { AppError, TorrentDownloadingError } from "./common/error";
import { createAddonCorsMiddleware, createApiCorsMiddleware } from "./api/cors";
import { createTorrentApi } from "./api/torrent-api";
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
import { YTSProvider } from "./provider/yts";
import { EztvProvider } from "./provider/eztv";
import { TorznabProvider } from "./provider/torznab";
import { MagnetzSearchProvider } from "./provider/magnetz";
import { AdminService } from "./service/admin-service";
import { parseMediaInfoRequest } from "./common/utils";
import { connectToDatabase } from "./service/db-initialization";
import {
    IndexedImdbRepository,
    IndexedTorrentRepository,
} from "./service/repository";
import { TPBClient } from "./client/tpb-client";
import { ScrapingAntClient } from "./client/scrapingant-client";
import { TMDBClient } from "./client/tmdb-client";
import { TMDBCatalogProvider } from "./provider/tmdb-catalog";
import { CatalogService } from "./service/catalog-service";
import {
    CATALOG_EXTRA_ROUTE,
    CATALOG_ROUTE,
    getCatalogRouteArgs,
    STREAM_ROUTE,
} from "./api/addon-routes";
import { MediaInfoResolver } from "./service/media-info-resolver";

const app = new Hono();

// Create shared ScrapingAnt client with rate limiting
const scrapingAntClient = new ScrapingAntClient(
    process.env.SCRAPINGANT_API_KEY || "",
);
const tpbClient = new TPBClient(scrapingAntClient);
const tmdbClient = new TMDBClient(process.env.TMDB_API_KEY || "");
// Initialize database and repositories first
const dbPromise = connectToDatabase(
    process.env.DB_CONN_STRING || "",
    process.env.DB_NAME || "",
);
const torrentRepository = new IndexedTorrentRepository(dbPromise);
const imdbRepository = new IndexedImdbRepository(dbPromise);
const torBoxService = new TorBoxService(
    process.env.TORBOX_API_TOKEN || "",
    torrentRepository,
);
const stremThru = new TorznabProvider({
    apiUrl: "https://stremthru.13377001.xyz/v0/torznab/api",
    name: "StremThru Torznab",
});
const bitmagnet = new TorznabProvider({
    apiUrl: "https://bitmagnetfortheweebs.midnightignite.me/torznab/api",
    name: "Bitmagnet Torznab",
});
const searchProviders: TorrentSearchProvider[] = [
    new TPBSearch(tpbClient),
    bitmagnet,
    new MagnetzSearchProvider(),
];
const cacheProviders: TorrentCacheProvider[] = [torBoxService];
const metaSearchProvider = new MetaSearchProvider(
    searchProviders,
    cacheProviders,
    createDefaultKeywordStrategyConfig(),
);
const zileanProvider = new ZileanProvider();
const torrentioProvider = new TorrentioProvider(scrapingAntClient);
const ytsProvider = new YTSProvider();
const tpbProvider = new TPBProvider(tpbClient);
const eztvProvider = new EztvProvider(scrapingAntClient);

// Create IndexingContext that will be shared by all strategies
const indexingContext = new IndexingContext(torrentRepository, imdbRepository);

// Initialize search strategies with providers and indexing context
const movieStrategy = new MovieSearchStrategy(
    [
        stremThru,
        bitmagnet,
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
        stremThru,
        bitmagnet,
        zileanProvider,
        eztvProvider,
        tpbProvider,
        metaSearchProvider,
    ],
    indexingContext,
);

const seasonPackStrategy = new SeasonPackSearchStrategy(
    [stremThru, bitmagnet, metaSearchProvider],
    indexingContext,
);

const episodeStrategy = new EpisodeSearchStrategy(
    [stremThru, bitmagnet, torrentioProvider, metaSearchProvider],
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
const mediaInfoResolver = new MediaInfoResolver(tmdbClient);
const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
    catalogService,
});
const adminService = new AdminService(torrentRepository, torBoxService);
const authService = new AuthService(process.env.NODE_ENV == "development");
const appBaseUrl = process.env.WEBSITE_HOSTNAME
    ? `https://${process.env.WEBSITE_HOSTNAME}`
    : `http://localhost:${process.env.PORT}`;
const CACHE_CONTROL_HEADER = "Cache-Control";

app.use("/api/*", createApiCorsMiddleware());
app.use("/api/*", authService.apiAuthenticator());
app.route("/api/torrents", createTorrentApi(adminService));

app.use("/:secretKey/manifest.json", createAddonCorsMiddleware());
app.use("/:secretKey/catalog/*", createAddonCorsMiddleware());
app.use("/:secretKey/stream/*", createAddonCorsMiddleware());
app.use("/:secretKey/download/*", createAddonCorsMiddleware());

app.get(
    "/:secretKey/manifest.json",
    authService.secretKeyAuthenticator(),
    async (ctx: Context) => {
        return ctx.json(addonService.getManifest());
    },
);

const handleCatalogRequest = async (ctx: Context) => {
    const { contentType, catalogId, catalogIdFile, extraArgsFile } =
        ctx.req.param();
    const catalogArgs = getCatalogRouteArgs({
        catalogId,
        catalogIdFile,
        extraArgsFile,
        querySkip: ctx.req.query("skip"),
    });

    const metas = await addonService.getCatalog(
        contentType as ContentType,
        catalogArgs.catalogId,
        catalogArgs.skip,
    );

    ctx.header(CACHE_CONTROL_HEADER, "public, max-age=21600"); // 6 hours
    return ctx.json({ metas });
};

app.get(
    CATALOG_ROUTE,
    authService.secretKeyAuthenticator(),
    handleCatalogRequest,
);
app.get(
    CATALOG_EXTRA_ROUTE,
    authService.secretKeyAuthenticator(),
    handleCatalogRequest,
);

app.get(STREAM_ROUTE, authService.secretKeyAuthenticator(), async (ctx) => {
    const { contentType, secretKey, mediaIdFile } = ctx.req.param();
    const mediaInfo = await mediaInfoResolver.resolve(
        parseMediaInfoRequest(contentType as ContentType, mediaIdFile),
    );
    const streamsResponse = await addonService.getStreams(
        `${appBaseUrl}/${secretKey}`,
        mediaInfo,
    );
    if (streamsResponse.shouldCache) {
        ctx.header(CACHE_CONTROL_HEADER, STREAMS_CACHE_CONTROL);
    }
    return ctx.json(streamsResponse);
});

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
