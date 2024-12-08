import express, { Request, Response, NextFunction } from "express";

import { AppError, TorrentDownloadingError } from "./model/error";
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
import { keywordByNameOnly } from "./provider/keyword-generator";
import { DOWNLOADING_ERROR_URL, SYSTEM_ERROR_URL } from "./common/constants";

const app = express();
const indexService = new IndexService({
    dbConnStr: process.env.DB_CONN_STRING || "",
    dbName: process.env.DB_NAME || "",
});
const searchProviders: TorrentSearchProvider[] = [
    new TPBSearch(keywordByNameOnly),
];
const metaSearchProvider = new MetaSearchProvider(searchProviders);
const providers: TorrentProvider[] = [
    new TorBoxProvider(process.env.TORBOX_API_TOKEN || ""),
    new ZileanProvider(),
    metaSearchProvider,
];
const torBoxService = new TorBoxService(process.env.TORBOX_API_TOKEN || "");
const torrentService = new TorrentService(providers);
const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
    torrentService,
});
const authService = new AuthService();
const appBaseUrl = process.env.WEBSITE_HOSTNAME
    ? `https://${process.env.WEBSITE_HOSTNAME}`
    : `http://localhost:${process.env.PORT}`;

app.get("/healthcheck", (_, res) => {
    res.json({ ok: true });
});

app.get("/:secretKey/manifest.json", (req, resp) => {
    authService.validate(req.params.secretKey);
    resp.json(addonService.getManifest());
});

app.get(
    "/:secretKey/stream/movie/:imdbCode(tt\\d+).json",
    async (req, resp) => {
        authService.validate(req.params.secretKey);
        resp.json(
            await addonService.getStreams(
                `${appBaseUrl}/${req.params.secretKey}`,
                new MediaInfo({
                    contentType: ContentType.MOVIE,
                    imdbCode: req.params.imdbCode,
                }),
            ),
        );
    },
);

app.get(
    "/:secretKey/stream/series/:imdbCode(tt\\d+)::season(\\d+)::episode(\\d+).json",
    async (req, resp) => {
        authService.validate(req.params.secretKey);
        resp.json(
            await addonService.getStreams(
                `${appBaseUrl}/${req.params.secretKey}`,
                new MediaInfo({
                    contentType: ContentType.SERIES,
                    imdbCode: req.params.imdbCode,
                    season: req.params.season,
                    episode: req.params.episode,
                }),
            ),
        );
    },
);

app.get(
    "/:secretKey/download/:hash([a-f0-9]{40})/:season(\\d+)::episode(\\d+)",
    async (req, resp) => {
        authService.validate(req.params.secretKey);
        const hash = req.params.hash;
        try {
            resp.redirect(
                await addonService.getDownloadLink({
                    hash: hash,
                    season: parseInt(req.params.season, 10),
                    episode: parseInt(req.params.episode, 10),
                }),
            );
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

export default app;
