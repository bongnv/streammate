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
import { bootstrapStorage } from "./service/db-initialization";
import { STREAM_ROUTE } from "./api/addon-routes";
import { MediaInfoResolver } from "./service/media-info-resolver";
import { TMDBClient } from "./client/tmdb-client";
import { TPBClient } from "./client/tpb-client";
import { ScrapingAntClient } from "./client/scrapingant-client";

const app = new Hono();

// Create shared ScrapingAnt client with rate limiting
const scrapingAntClient = new ScrapingAntClient(
    process.env.SCRAPINGANT_API_KEY,
);
const tpbClient = new TPBClient(scrapingAntClient);
const tmdbClient = new TMDBClient(process.env.TMDB_API_KEY || "");

// Initialize storage from required DB_CONN_STRING
const { torrentRepository, imdbRepository } = bootstrapStorage(
    process.env.DB_CONN_STRING,
);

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
const imdbProviders = [stremThru, bitmagnet];
const searchProviders: TorrentSearchProvider[] = [
    new TPBSearch(tpbClient),
    bitmagnet,
];
const magnetzApiKey = process.env.MAGNETZ_API_KEY?.trim();
if (magnetzApiKey) {
    imdbProviders.push(
        new TorznabProvider({
            apiUrl: "https://magnetz.eu/api/torznab",
            apiKey: magnetzApiKey,
            name: "Magnetz Torznab",
            retryWithPrefixedImdbId: false,
        }),
    );
} else {
    searchProviders.push(new MagnetzSearchProvider());
}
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

// Create IndexingContext shared by all strategies
const indexingContext = new IndexingContext(torrentRepository, imdbRepository);

const movieStrategy = new MovieSearchStrategy(
    [
        ...imdbProviders,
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
        ...imdbProviders,
        zileanProvider,
        eztvProvider,
        tpbProvider,
        metaSearchProvider,
    ],
    indexingContext,
);

const seasonPackStrategy = new SeasonPackSearchStrategy(
    [...imdbProviders, metaSearchProvider],
    indexingContext,
);

const episodeStrategy = new EpisodeSearchStrategy(
    [...imdbProviders, torrentioProvider, metaSearchProvider],
    indexingContext,
);

const indexService = new IndexService({
    movieStrategy,
    completeSeriesStrategy,
    seasonPackStrategy,
    episodeStrategy,
});

const mediaInfoResolver = new MediaInfoResolver(tmdbClient);

const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
});

const adminService = new AdminService(torrentRepository, torBoxService);
const authService = new AuthService(process.env.NODE_ENV == "development");
const appBaseUrl = process.env.WEBSITE_HOSTNAME
    ? `https://${process.env.WEBSITE_HOSTNAME}`
    : `http://localhost:${process.env.PORT}`;

const CACHE_CONTROL_HEADER = "Cache-Control";

app.get("/health", (ctx: Context) => ctx.json({ status: "ok" }));

app.use("/api/*", createApiCorsMiddleware());
app.use("/api/*", authService.apiAuthenticator());
app.route("/api/torrents", createTorrentApi(adminService));

app.use("/:secretKey/*", createAddonCorsMiddleware());

app.get(
    "/:secretKey/manifest.json",
    authService.secretKeyAuthenticator(),
    async (ctx: Context) => {
        return ctx.json(addonService.getManifest());
    },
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
