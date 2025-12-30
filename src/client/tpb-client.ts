import axios, { AxiosInstance, AxiosResponse } from "axios";
import pLimit from "p-limit";
import { REQUEST_TIMEOUT } from "../common/constants";

export class TPBClient {
    private readonly axiosClient: AxiosInstance;
    private readonly limit: ReturnType<typeof pLimit>;
    private readonly scrapingAntApiKey: string;

    constructor(scrapingAntApiKey: string) {
        if (!scrapingAntApiKey) {
            throw new Error(
                "SCRAPINGANT_API_KEY is required for TPBClient. Please set the environment variable.",
            );
        }

        this.scrapingAntApiKey = scrapingAntApiKey;
        // Rate limiter: 1 request per second
        this.limit = pLimit(1);

        // Create base TPB axios client
        this.axiosClient = axios.create({
            baseURL: "https://api.scrapingant.com/v2",
            timeout: REQUEST_TIMEOUT,
        });
    }

    public async get(url: string, config?: unknown): Promise<AxiosResponse> {
        return this.limit(async () => {
            const fullUrl = `https://apibay.org${url}`;
            return this.axiosClient.get(
                `/general?url=${encodeURIComponent(fullUrl)}&x-api-key=${this.scrapingAntApiKey}&browser=false`,
                config as Record<string, unknown>,
            );
        });
    }
}
