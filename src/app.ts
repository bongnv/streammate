import express, { Request, Response, NextFunction } from "express";

import { AppError } from "./model/app-error";
import { Addon } from "./addon";

const secretKeys = (process.env.SECRET_KEYS || "").split(",");

const app = express();
const addon = new Addon();

app.get("/healthcheck", (_, res) => {
    res.json({ ok: true });
});

app.get("/:secretKey/manifest.json", (req, resp) => {
    if (!secretKeys.includes(req.params.secretKey)) {
        throw new AppError(403, "Invalid secret key");
    }

    resp.json(addon.getManifest());
});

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
