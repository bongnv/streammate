import axios, { AxiosInstance, AxiosResponse } from "axios";
import * as async from "async";
import { SCRAPPING_ANT_REQUEST_TIMEOUT } from "../common/constants";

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
    private readonly axiosClient: AxiosInstance;
    private readonly queue: async.QueueObject<() => Promise<AxiosResponse>>;
    private readonly apiKey: string;

    constructor(apiKey: string) {
        if (!apiKey) {
            throw new Error(
                "SCRAPINGANT_API_KEY is required for ScrapingAntClient. Please set the environment variable.",
            );
        }

        this.apiKey = apiKey;

        // Create queue with concurrency of 1
        this.queue = async.queue(async (task: () => Promise<AxiosResponse>) => {
            return await task();
        }, 1);

        this.axiosClient = axios.create({
            baseURL: "https://api.scrapingant.com/v2",
            timeout: SCRAPPING_ANT_REQUEST_TIMEOUT,
        });
    }

    /**
     * Fetch a URL through ScrapingAnt with rate limiting
     * @param targetUrl The URL to scrape
     * @param config Optional axios config
     */
    public async get(
        targetUrl: string,
        config?: unknown,
    ): Promise<AxiosResponse> {
        return new Promise((resolve, reject) => {
            this.queue.push(async () => {
                try {
                    const response = await this.axiosClient.get(
                        `/general?url=${encodeURIComponent(targetUrl)}&x-api-key=${this.apiKey}&browser=false`,
                        config as Record<string, unknown>,
                    );
                    resolve(response);
                    return response;
                } catch (error) {
                    reject(error);
                    throw error;
                }
            });
        });
    }
}
