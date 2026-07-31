import { HttpClient, RequestOptions } from "../common/http-client";
import {
    SCRAPINGANT_SCRAPE_TIMEOUT_SECONDS,
    SCRAPPING_ANT_REQUEST_TIMEOUT,
} from "../common/constants";
import { PromiseQueue } from "../common/promise-queue";

/**
 * Shared ScrapingAnt client with centralized rate limiting.
 *
 * All calls to ScrapingAnt API are limited to 1 concurrent request
 * across all client instances that share the same ScrapingAntClient.
 *
 * This ensures we respect ScrapingAnt's rate limits and avoid
 * concurrent request issues.
 *
 * @example
 * ```typescript
 * // In app.ts, create ONE shared instance:
 * const scrapingAntClient = new ScrapingAntClient(process.env.SCRAPINGANT_API_KEY);
 *
 * // Pass it to all clients that need ScrapingAnt:
 * const tpbClient = new TPBClient(scrapingAntClient);
 * const magnetDBClient = new MagnetDBClient(scrapingAntClient);
 * const newClient = new NewScraperClient(scrapingAntClient);
 * ```
 */
export class ScrapingAntClient {
    private readonly httpClient: HttpClient;
    private readonly queue: PromiseQueue<Response>;
    private readonly apiKey?: string;

    constructor(apiKey?: string) {
        this.apiKey = apiKey?.trim() || undefined;

        // Create queue with concurrency of 1
        this.queue = new PromiseQueue<Response>();

        this.httpClient = new HttpClient({
            baseURL: "https://api.scrapingant.com/v2",
            timeout: SCRAPPING_ANT_REQUEST_TIMEOUT,
        });
    }

    /**
     * Fetch a URL through ScrapingAnt with rate limiting
     * @param targetUrl The URL to scrape
     * @param config Optional request config
     */
    public async get(targetUrl: string, config?: unknown): Promise<Response> {
        const apiKey = this.apiKey;
        if (!apiKey) {
            throw new Error(
                "SCRAPINGANT_API_KEY is required to use ScrapingAnt-backed providers.",
            );
        }

        return this.queue.push(async () => {
            const requestConfig = (config || {}) as RequestOptions;

            return await this.httpClient.get("/general", {
                ...requestConfig,
                params: {
                    ...requestConfig.params,
                    url: targetUrl,
                    "x-api-key": apiKey,
                    browser: false,
                    timeout: SCRAPINGANT_SCRAPE_TIMEOUT_SECONDS,
                },
            });
        });
    }
}
