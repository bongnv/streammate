import express, { Request, Response, NextFunction } from "express";
import ejs from "ejs";

import { AppError, TorrentDownloadingError } from "./common/error";
import { AddonService } from "./service/addon";
import { AuthService } from "./service/auth";
import { ContentType, MediaInfo } from "./model/media-info";
import { IndexService } from "./service/index-service";
import { TorBoxService } from "./service/torbox";
import { TorrentService } from "./service/torrent-service";
import { MetaSearchProvider } from "./provider/meta-search";
import { TorBoxProvider } from "./provider/torbox";
import { ZileanProvider } from "./provider/zilean";
import { TorrentProvider, TorrentSearchProvider } from "./provider/types";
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

const app = express();
const indexService = new IndexService({
    dbConnStr: process.env.DB_CONN_STRING || "",
    dbName: process.env.DB_NAME || "",
});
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
const providers: TorrentProvider[] = [
    new TorBoxProvider(process.env.TORBOX_API_TOKEN || ""),
    new ZileanProvider(),
    new TorrentioProvider(),
    new TPBProvider(),
    new YTSProvider(),
    metaSearchProvider,
];
const torrentService = new TorrentService(providers);
const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
    torrentService,
});
const adminService = new AdminService(indexService);
const authService = new AuthService(process.env.NODE_ENV == "development");
const appBaseUrl = process.env.WEBSITE_HOSTNAME
    ? `https://${process.env.WEBSITE_HOSTNAME}`
    : `http://localhost:${process.env.PORT}`;
const CACHE_CONTROL_HEADER = "Cache-Control";

app.engine("ejs", ejs.renderFile);
app.set("view engine", "ejs");

app.get(
    "/torrents/:hash([a-f0-9]{40})/view",
    authService.authenticator(),
    async (req, resp) => {
        resp.render(
            "updateTorrent",
            await adminService.getTorrent(req.params.hash),
        );
    },
);

app.get(
    "/torrents/:imdbCode(tt[0-9]+)/list",
    authService.authenticator(),
    async (req, resp) => {
        resp.render("listTorrents", {
            torrents: await adminService.listTorrents(req.params.imdbCode),
        });
    },
);

app.post(
    "/torrents/:hash([a-f0-9]{40})/update",
    authService.authenticator(),
    express.urlencoded({ extended: true }),
    async (req, resp) => {
        console.debug(`Updating: `, req.body);
        await adminService.updateTorrent({
            ...req.body,
            hash: req.params.hash,
        });
        resp.redirect("./view");
    },
);

app.get("/:secretKey/manifest.json", (req, resp) => {
    authService.validate(req.params.secretKey);
    resp.json(addonService.getManifest());
});

app.get(
    "/:secretKey/stream/movie/:imdbCode(tt\\d+).json",
    async (req, resp) => {
        handleGetStreams(
            req.params.secretKey,
            new MediaInfo({
                contentType: ContentType.MOVIE,
                imdbCode: req.params.imdbCode,
            }),
            resp,
        );
    },
);

app.get(
    "/:secretKey/stream/series/:imdbCode(tt\\d+)::season(\\d+)::episode(\\d+).json",
    async (req, resp) => {
        handleGetStreams(
            req.params.secretKey,
            new MediaInfo({
                contentType: ContentType.SERIES,
                imdbCode: req.params.imdbCode,
                season: req.params.season,
                episode: req.params.episode,
            }),
            resp,
        );
    },
);

app.head("/:secretKey/download/*", (req, resp) => {
    resp.sendStatus(405);
});

app.get(
    "/:secretKey/download/:hash([a-f0-9]{40})/:season(\\d+)::episode(\\d+)",
    async (req, resp) => {
        authService.validate(req.params.secretKey);
        const hash = req.params.hash;
        try {
            const downloadLink = await addonService.getDownloadLink({
                hash: hash,
                season: parseInt(req.params.season, 10),
                episode: parseInt(req.params.episode, 10),
            });
            resp.setHeader(CACHE_CONTROL_HEADER, DOWNLOAD_LINK_CACHE_CONTROL);
            resp.redirect(downloadLink);
        } catch (e) {
            if (e instanceof TorrentDownloadingError) {
                resp.redirect(DOWNLOADING_ERROR_URL);
            } else {
                console.log(`Got error when generating link for ${hash}`, e);
                resp.redirect(SYSTEM_ERROR_URL);
            }
        }
    },
);

app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
    if (err instanceof AppError) {
        res.status(err.status).json({
            message: err.message,
        });
    } else {
        next(err);
    }
});

async function handleGetStreams(
    secretKey: string,
    mediaInfo: MediaInfo,
    resp: Response,
): Promise<void> {
    authService.validate(secretKey);
    const streamsResponse = await addonService.getStreams(
        `${appBaseUrl}/${secretKey}`,
        mediaInfo,
    );
    if (streamsResponse.streams.length > 0) {
        resp.setHeader(CACHE_CONTROL_HEADER, STREAMS_CACHE_CONTROL);
    }
    resp.json(streamsResponse);
}

export default app;
