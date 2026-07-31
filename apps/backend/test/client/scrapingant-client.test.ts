import { ScrapingAntClient } from "../../src/client/scrapingant-client";

describe("ScrapingAntClient", () => {
    test("can be constructed without an API key and fails only when used", async () => {
        const client = new ScrapingAntClient();

        await expect(client.get("https://example.com")).rejects.toThrow(
            "SCRAPINGANT_API_KEY is required to use ScrapingAnt-backed providers.",
        );
    });

    test("passes the configured remote scrape timeout", async () => {
        const fetchSpy = jest
            .spyOn(global, "fetch")
            .mockResolvedValue(new Response("ok", { status: 200 }));
        const client = new ScrapingAntClient("api-key");

        await client.get("https://example.com/resource?foo=bar");

        const requestUrl = new URL(fetchSpy.mock.calls[0][0] as string);
        expect(requestUrl.origin).toBe("https://api.scrapingant.com");
        expect(requestUrl.pathname).toBe("/v2/general");
        expect(requestUrl.searchParams.get("url")).toBe(
            "https://example.com/resource?foo=bar",
        );
        expect(requestUrl.searchParams.get("x-api-key")).toBe("api-key");
        expect(requestUrl.searchParams.get("browser")).toBe("false");
        expect(requestUrl.searchParams.get("timeout")).toBe("9");

        fetchSpy.mockRestore();
    });
});
