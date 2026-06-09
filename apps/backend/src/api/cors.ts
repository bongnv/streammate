import { cors } from "hono/cors";
import { MiddlewareHandler } from "hono";

const DEFAULT_ADMIN_FRONTEND_ORIGINS = ["http://localhost:5173"];
const ALLOWED_API_METHODS = ["GET", "POST", "PUT", "OPTIONS"];
const ALLOWED_API_HEADERS = ["Authorization", "Content-Type"];

export function createApiCorsMiddleware(
    originsConfig = process.env.ADMIN_FRONTEND_ORIGINS || "",
): MiddlewareHandler {
    const allowedOrigins = parseAllowedOrigins(originsConfig);

    return cors({
        origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
        allowMethods: ALLOWED_API_METHODS,
        allowHeaders: ALLOWED_API_HEADERS,
    });
}

export function parseAllowedOrigins(originsConfig: string): Set<string> {
    return new Set([
        ...DEFAULT_ADMIN_FRONTEND_ORIGINS,
        ...originsConfig.split(",").map(normalizeOrigin).filter(Boolean),
    ]);
}

function normalizeOrigin(origin: string): string {
    return origin.trim().replace(/\/+$/, "");
}
