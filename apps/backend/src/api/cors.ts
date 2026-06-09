import { cors } from "hono/cors";
import { MiddlewareHandler } from "hono";

declare const __BUILD_ADMIN_FRONTEND_ORIGINS__: string | undefined;

const DEFAULT_ADMIN_FRONTEND_HOSTS = ["localhost", "127.0.0.1"];
const ALLOWED_API_METHODS = ["GET", "POST", "PUT", "OPTIONS"];
const ALLOWED_API_HEADERS = ["Authorization", "Content-Type"];
const ALLOWED_ADDON_METHODS = ["GET", "HEAD", "OPTIONS"];
const BUILD_ADMIN_FRONTEND_ORIGINS =
    typeof __BUILD_ADMIN_FRONTEND_ORIGINS__ === "string"
        ? __BUILD_ADMIN_FRONTEND_ORIGINS__
        : "";

export function createApiCorsMiddleware(
    originsConfig = BUILD_ADMIN_FRONTEND_ORIGINS,
    localFrontendPort = process.env.VITE_DEV_SERVER_PORT || "",
): MiddlewareHandler {
    const allowedOrigins = parseAllowedOrigins(
        originsConfig,
        localFrontendPort,
    );

    return cors({
        origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
        allowMethods: ALLOWED_API_METHODS,
        allowHeaders: ALLOWED_API_HEADERS,
    });
}

export function createAddonCorsMiddleware(): MiddlewareHandler {
    return cors({
        origin: "*",
        allowMethods: ALLOWED_ADDON_METHODS,
    });
}

export function parseAllowedOrigins(
    originsConfig: string,
    localFrontendPort = "",
): Set<string> {
    return new Set([
        ...getLocalFrontendOrigins(localFrontendPort),
        ...originsConfig.split(",").map(normalizeOrigin).filter(Boolean),
    ]);
}

function getLocalFrontendOrigins(localFrontendPort: string): string[] {
    const normalizedPort = localFrontendPort.trim();
    if (!/^\d+$/.test(normalizedPort)) {
        return [];
    }

    return DEFAULT_ADMIN_FRONTEND_HOSTS.map(
        (host) => `http://${host}:${normalizedPort}`,
    );
}

function normalizeOrigin(origin: string): string {
    return origin.trim().replace(/\/+$/, "");
}
