import { AppError } from "../common/error";
import { Request, Response, NextFunction } from "express";

const X_PRINCIPAL_HEADER = "x-ms-client-principal-name";

export class AuthService {
    private readonly secretKeys: Set<string>;
    private readonly skipAuthentication: boolean;

    constructor(skipAuthentication: boolean = false) {
        this.secretKeys = new Set((process.env.SECRET_KEYS || "").split(","));
        this.skipAuthentication = skipAuthentication;
    }

    public validate(secret: string) {
        if (!this.secretKeys.has(secret)) {
            throw new AppError(403, "Invalid secret key");
        }
    }

    public authenticator(): (
        req: Request,
        res: Response,
        next: NextFunction,
    ) => void {
        return this.skipAuthentication
            ? (_req, _res, next) => {
                  next();
              }
            : (req, res, next) => {
                  if (
                      !req.header(X_PRINCIPAL_HEADER) &&
                      !this.skipAuthentication
                  ) {
                      console.info("Request headers", req.headers);
                      res.redirect(
                          `/.auth/login/aad?post_login_redirect_uri=${req.originalUrl}`,
                      );
                      return;
                  }

                  console.info(
                      `Request is authenticated with`,
                      req.header(X_PRINCIPAL_HEADER),
                  );
                  next();
              };
    }
}
