import { AppError } from "../common/error";
import { Request, Response, NextFunction } from "express";

export class AuthService {
    private readonly secretKeys: Set<string>;

    constructor() {
        this.secretKeys = new Set((process.env.SECRET_KEYS || "").split(","));
    }

    public validate(secret: string) {
        if (!this.secretKeys.has(secret)) {
            throw new AppError(403, "Invalid secret key");
        }
    }

    public authenticate(req: Request, res: Response, next: NextFunction): void {
        console.info("Request headers", req.headers);
        if (!req.header("X-ZUMO-AUTH")) {
            console.info(`Request isn't authenticated`);
            res.redirect(
                `/.auth/login/aad`,
                // `/.auth/login/aad?post_login_redirect_uri=${req.originalUrl}`,
            );
            return;
        }

        console.info(`Request is authenticated`, req.header("X-ZUMO-AUTH"));
        next();
    }
}
