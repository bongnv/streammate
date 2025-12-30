import { AxiosResponse } from "axios";
import { ScrapingAntClient } from "./scrapingant-client";

export class TPBClient {
    private readonly scrapingAntClient: ScrapingAntClient;

    constructor(scrapingAntClient: ScrapingAntClient) {
        this.scrapingAntClient = scrapingAntClient;
    }

    public async get(url: string, config?: unknown): Promise<AxiosResponse> {
        const fullUrl = `https://apibay.org${url}`;
        return this.scrapingAntClient.get(fullUrl, config);
    }
}
