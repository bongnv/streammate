import { AxiosResponse } from "axios";
import { ScrapingAntClient } from "./scrapingant-client";

export class MagnetDBClient {
    private readonly scrapingAntClient: ScrapingAntClient;

    constructor(scrapingAntClient: ScrapingAntClient) {
        this.scrapingAntClient = scrapingAntClient;
    }

    public async get(url: string, config?: unknown): Promise<AxiosResponse> {
        const fullUrl = `https://magnetdb.com${url}`;
        return this.scrapingAntClient.get(fullUrl, config);
    }
}
