import { AppError } from "../common/error";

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
}
