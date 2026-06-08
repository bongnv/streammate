import { Hono } from "hono";
import { AppError } from "../../src/common/error";
import { AuthService } from "../../src/service/auth";

function createTestApp(authService: AuthService): Hono {
    const app = new Hono();

    app.use("/api/*", authService.apiAuthenticator());
    app.get("/api/protected", (ctx) => ctx.json({ ok: true }));
    app.get(
        "/:secretKey/manifest.json",
        authService.secretKeyAuthenticator(),
        (ctx) => ctx.json({ ok: true }),
    );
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

describe("AuthService", () => {
    const originalSecretKeys = process.env.SECRET_KEYS;

    beforeEach(() => {
        process.env.SECRET_KEYS = "alpha,beta";
    });

    afterAll(() => {
        process.env.SECRET_KEYS = originalSecretKeys;
    });

    describe("apiAuthenticator", () => {
        test("allows requests with a valid bearer token", async () => {
            const app = createTestApp(new AuthService());

            const response = await app.request("/api/protected", {
                headers: {
                    Authorization: "Bearer alpha",
                },
            });

            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toEqual({ ok: true });
        });

        test("returns 401 for missing bearer token", async () => {
            const app = createTestApp(new AuthService());

            const response = await app.request("/api/protected");

            expect(response.status).toBe(401);
            await expect(response.json()).resolves.toEqual({
                message: "Missing bearer token",
            });
        });

        test("returns 401 for malformed bearer token", async () => {
            const app = createTestApp(new AuthService());

            const response = await app.request("/api/protected", {
                headers: {
                    Authorization: "alpha",
                },
            });

            expect(response.status).toBe(401);
            await expect(response.json()).resolves.toEqual({
                message: "Malformed bearer token",
            });
        });

        test("returns 403 for unknown bearer token", async () => {
            const app = createTestApp(new AuthService());

            const response = await app.request("/api/protected", {
                headers: {
                    Authorization: "Bearer gamma",
                },
            });

            expect(response.status).toBe(403);
            await expect(response.json()).resolves.toEqual({
                message: "Invalid bearer token",
            });
        });
    });

    describe("secretKeyAuthenticator", () => {
        test("still allows existing path-based secret key auth", async () => {
            const app = createTestApp(new AuthService());

            const response = await app.request("/alpha/manifest.json");

            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toEqual({ ok: true });
        });

        test("still rejects invalid path-based secret keys", async () => {
            const app = createTestApp(new AuthService());

            const response = await app.request("/gamma/manifest.json");

            expect(response.status).toBe(403);
            await expect(response.json()).resolves.toEqual({
                message: "Invalid secret key",
            });
        });
    });
});
