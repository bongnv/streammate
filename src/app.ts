import express, { Request, Response, NextFunction } from "express";

import { AppError } from "./model/error";
import { AddonService } from "./service/addon";
import { AuthService } from "./service/auth";
import { ContentType, MediaInfo } from "./model/media-info";
import { IndexService } from "./service/index-service";
import { TorBoxService } from "./service/torbox";
import { TorrentService } from "./service/torrent-service";
import { MediaMetaService } from "./service/media-meta-service";
import { TorBoxProvider } from "./provider/torbox";

const app = express();
const indexService = new IndexService({
    dbConnStr: process.env.DB_CONN_STRING || "",
    dbName: process.env.DB_NAME || "",
});
const providers = [new TorBoxProvider(process.env.TORBOX_API_TOKEN || "")];
const torBoxService = new TorBoxService(process.env.TORBOX_API_TOKEN || "");
const mediaMetaService = new MediaMetaService();
const torrentService = new TorrentService(mediaMetaService, providers);
const addonService = new AddonService({
    indexService,
    debridService: torBoxService,
    torrentService,
    baseUrl: process.env.WEBSITE_HOSTNAME
        ? `https://${process.env.WEBSITE_HOSTNAME}`
        : `http://localhost:${process.env.PORT}`,
});
const authService = new AuthService();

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
