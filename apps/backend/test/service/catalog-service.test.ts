import { CatalogService } from "../../src/service/catalog-service";
import { TMDBCatalogProvider } from "../../src/provider/tmdb-catalog";
import { ContentType } from "../../src/model/media-info";
import { MetaPreview } from "../../src/model/catalog";

jest.mock("../../src/provider/tmdb-catalog");

const mockProvider = {
    getCatalogDefinitions: jest.fn(),
    getCatalog: jest.fn(),
} as unknown as jest.Mocked<TMDBCatalogProvider>;

beforeEach(() => {
    jest.clearAllMocks();
});

test("should return all catalog definitions from provider", () => {
    const mockCatalogs = [
        {
            id: "kdrama-popular",
            type: ContentType.SERIES,
            name: "Popular K-Drama",
            extra: [{ name: "skip", isRequired: false }],
        },
    ];

    mockProvider.getCatalogDefinitions.mockReturnValue(mockCatalogs);

    const service = new CatalogService(mockProvider);
    const result = service.getAllCatalogs();

    expect(result).toEqual(mockCatalogs);
    expect(mockProvider.getCatalogDefinitions).toHaveBeenCalledTimes(1);
});

test("should fetch catalog from provider on first call", async () => {
    const mockMetas: MetaPreview[] = [
        {
            id: "tt12345",
            type: ContentType.SERIES,
            name: "Test Show",
            poster: "poster.jpg",
            description: "A test show",
            releaseInfo: "2021",
            imdbRating: "8.0",
        },
    ];

    mockProvider.getCatalog.mockResolvedValue(mockMetas);

    const service = new CatalogService(mockProvider);
    const result = await service.getCatalog(
        ContentType.SERIES,
        "kdrama-popular",
        0,
    );

    expect(result).toEqual(mockMetas);
    expect(mockProvider.getCatalog).toHaveBeenCalledWith("kdrama-popular", 0);
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(1);
});

test("should cache catalog results and return from cache on subsequent calls", async () => {
    const mockMetas: MetaPreview[] = [
        {
            id: "tt12345",
            type: ContentType.SERIES,
            name: "Test Show",
        },
    ];

    mockProvider.getCatalog.mockResolvedValue(mockMetas);

    const service = new CatalogService(mockProvider);

    // First call - fetches from provider
    const result1 = await service.getCatalog(
        ContentType.SERIES,
        "kdrama-popular",
        0,
    );
    expect(result1).toEqual(mockMetas);

    // Second call - returns from cache
    const result2 = await service.getCatalog(
        ContentType.SERIES,
        "kdrama-popular",
        0,
    );
    expect(result2).toEqual(mockMetas);

    // Provider should only be called once
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(1);
});

test("should use separate cache keys for different catalog types", async () => {
    const mockSeriesMetas: MetaPreview[] = [
        {
            id: "tt11111",
            type: ContentType.SERIES,
            name: "Series Show",
        },
    ];

    const mockMovieMetas: MetaPreview[] = [
        {
            id: "tt22222",
            type: ContentType.MOVIE,
            name: "Movie Title",
        },
    ];

    mockProvider.getCatalog
        .mockResolvedValueOnce(mockSeriesMetas)
        .mockResolvedValueOnce(mockMovieMetas);

    const service = new CatalogService(mockProvider);

    await service.getCatalog(ContentType.SERIES, "test-catalog", 0);
    await service.getCatalog(ContentType.MOVIE, "test-catalog", 0);

    // Should call provider twice for different types
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(2);
});

test("should use separate cache keys for different skip values", async () => {
    const mockMetas1: MetaPreview[] = [
        { id: "tt11111", type: ContentType.SERIES, name: "Show 1" },
    ];
    const mockMetas2: MetaPreview[] = [
        { id: "tt22222", type: ContentType.SERIES, name: "Show 2" },
    ];

    mockProvider.getCatalog
        .mockResolvedValueOnce(mockMetas1)
        .mockResolvedValueOnce(mockMetas2);

    const service = new CatalogService(mockProvider);

    await service.getCatalog(ContentType.SERIES, "kdrama-popular", 0);
    await service.getCatalog(ContentType.SERIES, "kdrama-popular", 20);

    // Should call provider twice for different skip values
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(2);
});

test("should refresh cache after TTL expires", async () => {
    const mockMetas: MetaPreview[] = [
        { id: "tt12345", type: ContentType.SERIES, name: "Test" },
    ];

    mockProvider.getCatalog.mockResolvedValue(mockMetas);

    // Mock Date.now() to control time
    const originalDateNow = Date.now;
    let currentTime = 1000000000000;
    Date.now = jest.fn(() => currentTime);

    const service = new CatalogService(mockProvider);

    // First call
    await service.getCatalog(ContentType.SERIES, "kdrama-popular", 0);
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(1);

    // Second call immediately - uses cache
    await service.getCatalog(ContentType.SERIES, "kdrama-popular", 0);
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(1);

    // Advance time by 7 hours (beyond 6-hour TTL)
    currentTime += 7 * 60 * 60 * 1000;

    // Third call after TTL - fetches fresh data
    await service.getCatalog(ContentType.SERIES, "kdrama-popular", 0);
    expect(mockProvider.getCatalog).toHaveBeenCalledTimes(2);

    // Restore original Date.now
    Date.now = originalDateNow;
});

test("should handle provider errors", async () => {
    mockProvider.getCatalog.mockRejectedValue(new Error("TMDB API Error"));

    const service = new CatalogService(mockProvider);

    await expect(
        service.getCatalog(ContentType.SERIES, "kdrama-popular", 0),
    ).rejects.toThrow("TMDB API Error");
});
