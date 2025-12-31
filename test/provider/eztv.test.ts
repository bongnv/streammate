import { EztvProvider } from "../../src/provider/eztv";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { ScrapingAntClient } from "../../src/client/scrapingant-client";
import { SearchType } from "../../src/common/types";

jest.mock("../../src/client/scrapingant-client");

const mockScrapingAntClient = {
    get: jest.fn(),
} as unknown as jest.Mocked<ScrapingAntClient>;

// Helper to create mock Response objects
function createMockResponse(data: unknown): Response {
    const jsonData = JSON.stringify(data);
    return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Headers({ "content-type": "application/json" }),
        text: () => Promise.resolve(jsonData),
        json: () => Promise.resolve(data),
    } as Response;
}

beforeEach(() => {
    jest.clearAllMocks();
});

test("should fetch complete series torrents from EZTV with pagination", async () => {
    const mockPage1Response = createMockResponse({
        torrents: Array(100)
            .fill(null)
            .map((_, i) => ({
                hash: `hash${i + 1}`,
                filename: `The.Sinner.S04E${i + 1}.mkv`,
                title: `The Sinner S04E${i + 1} 1080p HEVC x265 EZTV`,
                season: "4",
                episode: `${i + 1}`,
                seeds: 10 + i,
                size_bytes: "479545240",
            })),
    });

    const mockPage2Response = createMockResponse({
        torrents: Array(29)
            .fill(null)
            .map((_, i) => ({
                hash: `hash${i + 101}`,
                filename: `The.Sinner.S04E${i + 101}.mkv`,
                title: `The Sinner S04E${i + 101} 1080p HEVC x265 EZTV`,
                season: "4",
                episode: `${i + 101}`,
                seeds: 5 + i,
                size_bytes: "479545240",
            })),
    });

    mockScrapingAntClient.get
        .mockResolvedValueOnce(mockPage1Response)
        .mockResolvedValueOnce(mockPage2Response);

    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt6048596",
        season: "4",
        episode: "8",
    });

    const results = await provider.fetchTorrents(
        SearchType.COMPLETE_SERIES,
        mediaInfo,
    );

    expect(results.length).toBe(129);
    expect(results[0].hash).toBe("hash1");
    expect(results[100].hash).toBe("hash101");
    expect(mockScrapingAntClient.get).toHaveBeenCalledTimes(2);
    expect(mockScrapingAntClient.get).toHaveBeenNthCalledWith(
        1,
        "https://eztv.yt/api/get-torrents?imdb_id=6048596&limit=100&page=1",
    );
    expect(mockScrapingAntClient.get).toHaveBeenNthCalledWith(
        2,
        "https://eztv.yt/api/get-torrents?imdb_id=6048596&limit=100&page=2",
    );
});

test("should stop pagination when no more results", async () => {
    const mockResponse = createMockResponse({
        torrents: Array(50)
            .fill(null)
            .map((_, i) => ({
                hash: `hash${i}`,
                filename: `test.S01E${i}.mkv`,
                title: `Test S01E${i} 1080p`,
                season: "1",
                episode: `${i}`,
                seeds: 5,
                size_bytes: "1000000",
            })),
    });

    mockScrapingAntClient.get.mockResolvedValueOnce(mockResponse);

    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt0412142",
    });

    const results = await provider.fetchTorrents(
        SearchType.COMPLETE_SERIES,
        mediaInfo,
    );

    expect(results.length).toBe(50);
    expect(mockScrapingAntClient.get).toHaveBeenCalledTimes(1);
});

test("should handle API errors gracefully", async () => {
    mockScrapingAntClient.get.mockRejectedValue(new Error("Network error"));

    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt0412142",
    });

    const results = await provider.fetchTorrents(
        SearchType.COMPLETE_SERIES,
        mediaInfo,
    );

    expect(results).toEqual([]);
});

test("should handle empty response", async () => {
    mockScrapingAntClient.get.mockResolvedValue(createMockResponse({}));

    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt0412142",
    });

    const results = await provider.fetchTorrents(
        SearchType.COMPLETE_SERIES,
        mediaInfo,
    );

    expect(results).toEqual([]);
});

test("should return empty array for non-COMPLETE_SERIES search type", async () => {
    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt0412142",
    });

    const results = await provider.fetchTorrents(
        SearchType.SEASON_PACK,
        mediaInfo,
    );

    expect(results).toEqual([]);
    expect(mockScrapingAntClient.get).not.toHaveBeenCalled();
});
