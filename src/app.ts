import express from "express";

const app = express();
app.get("/healthcheck", (_, res) => {
    res.json({ ok: true });
});

export default app;
