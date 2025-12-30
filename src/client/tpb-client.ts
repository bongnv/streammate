import axios, { AxiosInstance, AxiosResponse } from "axios";
import pLimit from "p-limit";
import { REQUEST_TIMEOUT } from "../common/constants";

export class TPBClient {
    private readonly axiosClient: AxiosInstance;
    private readonly limit: ReturnType<typeof pLimit>;
    private readonly scrapingAntApiKey: string;

    constructor(scrapingAntApiKey = "") {
        this.scrapingAntApiKey = scrapingAntApiKey;
        // Rate limiter: 1 request per second
        this.limit = pLimit(1);

        // Create base TPB axios client
        this.axiosClient = axios.create({
            baseURL: this.useScrapingAnt()
                ? "https://api.scrapingant.com/v2"
                : "https://apibay.org",
            timeout: REQUEST_TIMEOUT,
        });
    }

    private useScrapingAnt(): boolean {
        return !!this.scrapingAntApiKey;
    }

    public async get(url: string, config?: unknown): Promise<AxiosResponse> {
        return this.limit(async () => {
            if (this.useScrapingAnt()) {
                // Use ScrapingAnt to bypass 403
                const fullUrl = `https://apibay.org${url}`;
                return this.axiosClient.get(
                    `/general?url=${encodeURIComponent(fullUrl)}&x-api-key=${this.scrapingAntApiKey}`,
                    config as Record<string, unknown>,
                );
            } else {
                // Direct request
                return this.axiosClient.get(
                    url,
                    config as Record<string, unknown>,
                );
            }
        });
    }
}
