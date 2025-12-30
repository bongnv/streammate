import { EztvProvider } from "../../src/provider/eztv";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { ScrapingAntClient } from "../../src/client/scrapingant-client";
import { AxiosResponse } from "axios";

jest.mock("../../src/client/scrapingant-client");

const mockScrapingAntClient = {
    get: jest.fn(),
} as unknown as jest.Mocked<ScrapingAntClient>;

beforeEach(() => {
    jest.clearAllMocks();
});

test("should fetch complete series torrents from EZTV with pagination", async () => {
    const mockPage1Response = {
        data: {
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
        },
    } as AxiosResponse;

    const mockPage2Response = {
        data: {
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
        },
    } as AxiosResponse;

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

    const results = await provider.fetchCompleteSeriesTorrents(mediaInfo);

    expect(results.length).toBe(129);
    expect(results[0].hash).toBe("hash1");
    expect(results[100].hash).toBe("hash101");
    expect(mockScrapingAntClient.get).toHaveBeenCalledTimes(2);
    expect(mockScrapingAntClient.get).toHaveBeenNthCalledWith(
        1,
        "https://eztv.yt/api/get-torrents?imdb_id=tt6048596&limit=100&page=1",
    );
    expect(mockScrapingAntClient.get).toHaveBeenNthCalledWith(
        2,
        "https://eztv.yt/api/get-torrents?imdb_id=tt6048596&limit=100&page=2",
    );
});

test("should stop pagination when no more results", async () => {
    const mockResponse = {
        data: {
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
        },
    } as AxiosResponse;

    mockScrapingAntClient.get.mockResolvedValueOnce(mockResponse);

    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt0412142",
    });

    const results = await provider.fetchCompleteSeriesTorrents(mediaInfo);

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

    const results = await provider.fetchCompleteSeriesTorrents(mediaInfo);

    expect(results).toEqual([]);
});

test("should handle empty response", async () => {
    mockScrapingAntClient.get.mockResolvedValue({
        data: {},
    } as AxiosResponse);

    const provider = new EztvProvider(mockScrapingAntClient);
    const mediaInfo = new MediaInfo({
        contentType: ContentType.SERIES,
        imdbCode: "tt0412142",
    });

    const results = await provider.fetchCompleteSeriesTorrents(mediaInfo);

    expect(results).toEqual([]);
});
