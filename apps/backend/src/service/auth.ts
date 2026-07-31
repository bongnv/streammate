import { AppError } from "../common/error";
import { Context, MiddlewareHandler, Next } from "hono";

const BEARER_PREFIX = "Bearer ";

export class AuthService {
    private readonly secretKeys: Set<string>;
    private readonly skipAuthentication: boolean;

    constructor(skipAuthentication: boolean = false) {
        this.secretKeys = new Set(
            (process.env.SECRET_KEYS || "")
                .split(",")
                .map((secretKey) => secretKey.trim())
                .filter(Boolean),
        );
        this.skipAuthentication = skipAuthentication;
    }

    public secretKeyAuthenticator(): MiddlewareHandler {
        return async (ctx: Context, next: Next): Promise<void | Response> => {
            if (this.skipAuthentication) {
                await next();
                return;
            }

            const secretKey = ctx.req.param("secretKey");
            if (!secretKey || !this.secretKeys.has(secretKey)) {
                throw new AppError(403, "Invalid secret key");
            }

            await next();
        };
    }

    public apiAuthenticator(): MiddlewareHandler {
        return async (ctx: Context, next: Next): Promise<void> => {
            const authorizationHeader = ctx.req.header("Authorization");
            if (!authorizationHeader) {
                throw new AppError(401, "Missing bearer token");
            }

            if (!authorizationHeader.startsWith(BEARER_PREFIX)) {
                throw new AppError(401, "Malformed bearer token");
            }

            const secretKey = authorizationHeader
                .slice(BEARER_PREFIX.length)
                .trim();
            if (!secretKey || !this.secretKeys.has(secretKey)) {
                throw new AppError(403, "Invalid bearer token");
            }

            await next();
        };
    }
}
