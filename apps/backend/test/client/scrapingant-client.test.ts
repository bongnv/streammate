import { ScrapingAntClient } from "../../src/client/scrapingant-client";

describe("ScrapingAntClient", () => {
    test("can be constructed without an API key and fails only when used", async () => {
        const client = new ScrapingAntClient();

        await expect(client.get("https://example.com")).rejects.toThrow(
            "SCRAPINGANT_API_KEY is required to use ScrapingAnt-backed providers.",
        );
    });
});
