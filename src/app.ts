import express, { Request, Response, NextFunction } from "express";

import { AppError } from "./model/error";
import { AddonService } from "./service/addon";
import { AuthService } from "./service/auth";
import { ContentType, MediaInfo } from "./model/media-info";

const app = express();
const addonService = new AddonService();
const authService = new AuthService();

app.get("/healthcheck", (_, res) => {
    res.json({ ok: true });
});

app.get("/:secretKey/manifest.json", (req, resp) => {
    authService.validate(req.params.secretKey);
    resp.json(addonService.getManifest());
});

app.get("/:secretKey/stream/movie/:imdbCode(tt\\d+).json", (req, resp) => {
    authService.validate(req.params.secretKey);
    resp.json(
        addonService.getStreams(
            new MediaInfo({
                contentType: ContentType.MOVIE,
                imdbCode: req.params.imdbCode,
            }),
        ),
    );
});

app.get(
    "/:secretKey/stream/series/:imdbCode(tt\\d+)::season(\\d+)::episode(\\d+).json",
    (req, resp) => {
        authService.validate(req.params.secretKey);
        resp.json(
            addonService.getStreams(
                new MediaInfo({
                    contentType: ContentType.MOVIE,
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
