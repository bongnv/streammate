import { Hono } from "hono";
import {
    createAddonCorsMiddleware,
    createApiCorsMiddleware,
    parseAllowedOrigins,
} from "../../src/api/cors";
import { AppError } from "../../src/common/error";
import { AuthService } from "../../src/service/auth";

function createTestApp(
    originsConfig?: string,
    localFrontendPort = "5173",
): Hono {
    const app = new Hono();
    app.use(
        "/api/*",
        createApiCorsMiddleware(originsConfig, localFrontendPort),
    );
    app.use("/api/*", new AuthService().apiAuthenticator());
    app.get("/api/health", (ctx) => ctx.json({ ok: true }));
    app.onError((err: Error, ctx) => {
        if (err instanceof AppError) {
            ctx.status(err.status as never);
            return ctx.json({ message: err.message });
        }

        ctx.status(500);
        return ctx.json({ message: err.message });
    });
    return app;
}

describe("API CORS", () => {
    const originalSecretKeys = process.env.SECRET_KEYS;
    const originalAdminFrontendOrigins = process.env.ADMIN_FRONTEND_ORIGINS;

    beforeEach(() => {
        process.env.SECRET_KEYS = "secret";
    });

    afterAll(() => {
        process.env.SECRET_KEYS = originalSecretKeys;
        process.env.ADMIN_FRONTEND_ORIGINS = originalAdminFrontendOrigins;
    });

    test("includes local Vite origins from configured frontend port", () => {
        expect(parseAllowedOrigins("", "5173")).toContain(
            "http://localhost:5173",
        );
        expect(parseAllowedOrigins("", "5173")).toContain(
            "http://127.0.0.1:5173",
        );
        expect(parseAllowedOrigins("", "5173")).not.toContain(
            "http://localhost:5174",
        );
    });

    test("reads allowed origins from ADMIN_FRONTEND_ORIGINS at runtime", async () => {
        process.env.ADMIN_FRONTEND_ORIGINS = "https://runtime.example.com";
        const app = createTestApp(undefined, "");

        const response = await app.request("/api/health", {
            headers: {
                Authorization: "Bearer secret",
                Origin: "https://runtime.example.com",
            },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
            "https://runtime.example.com",
        );
    });

    test("includes configured Cloudflare frontend origins", async () => {
        const app = createTestApp("https://streammate.pages.dev");

        const response = await app.request("/api/health", {
            headers: {
                Authorization: "Bearer secret",
                Origin: "https://streammate.pages.dev",
            },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
            "https://streammate.pages.dev",
        );
    });

    test("does not send permissive CORS headers for unconfigured origins", async () => {
        const app = createTestApp("https://streammate.pages.dev");

        const response = await app.request("/api/health", {
            headers: {
                Authorization: "Bearer secret",
                Origin: "https://example.com",
            },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    test("handles allowed preflight requests before API auth", async () => {
        const app = createTestApp("https://streammate.pages.dev");

        const response = await app.request("/api/health", {
            method: "OPTIONS",
            headers: {
                Origin: "http://localhost:5173",
                "Access-Control-Request-Method": "PUT",
                "Access-Control-Request-Headers": "Authorization, Content-Type",
            },
        });

        expect(response.status).toBe(204);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(
            "http://localhost:5173",
        );
        expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
            "GET,POST,PUT,OPTIONS",
        );
        expect(response.headers.get("Access-Control-Allow-Headers")).toBe(
            "Authorization,Content-Type",
        );
    });
});

describe("Stremio addon CORS", () => {
    test("allows all origins for addon routes", async () => {
        const app = new Hono();
        app.use("/:secretKey/manifest.json", createAddonCorsMiddleware());
        app.get("/:secretKey/manifest.json", (ctx) => ctx.json({ ok: true }));

        const response = await app.request("/alpha/manifest.json", {
            headers: {
                Origin: "https://web.stremio.com",
            },
        });

        expect(response.status).toBe(200);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    });

    test("handles addon preflight requests before auth", async () => {
        const app = new Hono();
        app.use("/:secretKey/catalog/*", createAddonCorsMiddleware());
        app.get("/:secretKey/catalog/:type/:id.json", (ctx) =>
            ctx.json({ metas: [] }),
        );

        const response = await app.request(
            "/alpha/catalog/series/kdrama-popular.json",
            {
                method: "OPTIONS",
                headers: {
                    Origin: "https://web.stremio.com",
                    "Access-Control-Request-Method": "GET",
                },
            },
        );

        expect(response.status).toBe(204);
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
        expect(response.headers.get("Access-Control-Allow-Methods")).toBe(
            "GET,HEAD,OPTIONS",
        );
    });
});
