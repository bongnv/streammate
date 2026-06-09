import { Hono } from "hono";
import {
    CATALOG_EXTRA_ROUTE,
    CATALOG_ROUTE,
    getCatalogRouteArgs,
} from "../../src/api/addon-routes";

function createCatalogRouteTestApp(): Hono {
    const app = new Hono();
    const handler = (ctx: {
        req: {
            param: () => Record<string, string>;
            query: (name: string) => string | undefined;
        };
        json: (data: object) => Response;
    }) => {
        const params = ctx.req.param();
        return ctx.json({
            contentType: params.contentType,
            ...getCatalogRouteArgs({
                catalogId: params.catalogId,
                catalogIdFile: params.catalogIdFile,
                extraArgsFile: params.extraArgsFile,
                querySkip: ctx.req.query("skip"),
            }),
        });
    };

    app.get(CATALOG_ROUTE, handler);
    app.get(CATALOG_EXTRA_ROUTE, handler);

    return app;
}

describe("addon catalog routes", () => {
    test("matches the base catalog route", async () => {
        const app = createCatalogRouteTestApp();

        const response = await app.request(
            "/alpha/catalog/series/kdrama-popular.json",
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            contentType: "series",
            catalogId: "kdrama-popular",
            skip: 0,
        });
    });

    test("keeps backwards-compatible query-string skip support", async () => {
        const app = createCatalogRouteTestApp();

        const response = await app.request(
            "/alpha/catalog/series/kdrama-popular.json?skip=40",
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            contentType: "series",
            catalogId: "kdrama-popular",
            skip: 40,
        });
    });

    test("matches the Stremio extra-args catalog route", async () => {
        const app = createCatalogRouteTestApp();

        const response = await app.request(
            "/alpha/catalog/series/kdrama-popular/skip=100.json",
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            contentType: "series",
            catalogId: "kdrama-popular",
            skip: 100,
        });
    });

    test("parses skip from mixed extra args", async () => {
        const app = createCatalogRouteTestApp();

        const response = await app.request(
            "/alpha/catalog/series/kdrama-popular/genre=Drama&skip=200.json",
        );

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
            contentType: "series",
            catalogId: "kdrama-popular",
            skip: 200,
        });
    });
});
