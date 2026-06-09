import { Hono } from "hono";
import {
    createApiCorsMiddleware,
    parseAllowedOrigins,
} from "../../src/api/cors";
import { AppError } from "../../src/common/error";
import { AuthService } from "../../src/service/auth";

function createTestApp(originsConfig?: string): Hono {
    const app = new Hono();
    app.use("/api/*", createApiCorsMiddleware(originsConfig));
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

    beforeEach(() => {
        process.env.SECRET_KEYS = "secret";
    });

    afterAll(() => {
        process.env.SECRET_KEYS = originalSecretKeys;
    });

    test("includes localhost Vite origin by default", () => {
        expect(parseAllowedOrigins("")).toContain("http://localhost:5173");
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
