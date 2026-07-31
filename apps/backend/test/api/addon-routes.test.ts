import { Hono } from "hono";
import { STREAM_ROUTE } from "../../src/api/addon-routes";

describe("addon stream route", () => {
    test("matches IMDb stream IDs", async () => {
        const app = new Hono();
        app.get(STREAM_ROUTE, (ctx) => ctx.json(ctx.req.param()));

        const response = await app.request(
            "/alpha/stream/movie/tt0133093.json",
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
            secretKey: "alpha",
            contentType: "movie",
            mediaIdFile: "tt0133093.json",
        });
    });

    test("matches TMDB stream IDs", async () => {
        const app = new Hono();
        app.get(STREAM_ROUTE, (ctx) => ctx.json(ctx.req.param()));

        const response = await app.request(
            "/alpha/stream/series/tmdb:1399:2:10.json",
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({
            secretKey: "alpha",
            contentType: "series",
            mediaIdFile: "tmdb:1399:2:10.json",
        });
    });
});
