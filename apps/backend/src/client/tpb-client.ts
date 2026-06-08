import { ScrapingAntClient } from "./scrapingant-client";

export class TPBClient {
    private readonly scrapingAntClient: ScrapingAntClient;

    constructor(scrapingAntClient: ScrapingAntClient) {
        this.scrapingAntClient = scrapingAntClient;
    }

    public async get(url: string, config?: unknown): Promise<Response> {
        const fullUrl = `https://apibay.org${url}`;
        return this.scrapingAntClient.get(fullUrl, config);
    }
}
