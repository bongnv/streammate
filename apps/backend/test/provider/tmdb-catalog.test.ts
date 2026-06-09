import { TMDBCatalogProvider } from "../../src/provider/tmdb-catalog";
import { TMDBClient } from "../../src/client/tmdb-client";
import { ContentType } from "../../src/model/media-info";
import { TMDBTvShow } from "../../src/model/catalog";

jest.mock("../../src/client/tmdb-client");

const mockTMDBClient = {
    discoverTv: jest.fn(),
    getTvExternalIds: jest.fn(),
} as unknown as jest.Mocked<TMDBClient>;

beforeEach(() => {
    jest.clearAllMocks();
});

test("should return catalog definitions with correct structure", () => {
    const provider = new TMDBCatalogProvider(mockTMDBClient);
    const catalogs = provider.getCatalogDefinitions();

    expect(catalogs).toHaveLength(1);
    expect(catalogs[0]).toEqual({
        id: "kdrama-popular",
        type: ContentType.SERIES,
        name: "Popular K-Drama",
        extra: [{ name: "skip", isRequired: false }],
    });
});

test("should fetch popular K-Drama with IMDB IDs", async () => {
    const mockTvShows: TMDBTvShow[] = [
        {
            id: 100,
            name: "Squid Game",
            original_language: "ko",
            poster_path: "/poster1.jpg",
            backdrop_path: "/backdrop1.jpg",
            overview: "A survival drama",
            first_air_date: "2021-09-17",
            vote_average: 8.5,
        },
        {
            id: 101,
            name: "Crash Landing on You",
            original_language: "ko",
            poster_path: "/poster2.jpg",
            backdrop_path: null,
            overview: "A romantic drama",
            first_air_date: "2019-12-14",
            vote_average: 8.7,
        },
    ];

    mockTMDBClient.discoverTv.mockResolvedValue({
        results: mockTvShows,
    });

    mockTMDBClient.getTvExternalIds
        .mockResolvedValueOnce({ imdb_id: "tt10919420", tvdb_id: 12345 })
        .mockResolvedValueOnce({ imdb_id: "tt10850932", tvdb_id: 67890 });

    const provider = new TMDBCatalogProvider(mockTMDBClient);
    const result = await provider.getCatalog("kdrama-popular", 0);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
        id: "tt10919420",
        type: ContentType.SERIES,
        name: "Squid Game",
        poster: "https://image.tmdb.org/t/p/w500/poster1.jpg",
        background: "https://image.tmdb.org/t/p/w1280/backdrop1.jpg",
        description: "A survival drama",
        releaseInfo: "2021",
        imdbRating: "8.5",
    });
    expect(result[1]).toEqual({
        id: "tt10850932",
        type: ContentType.SERIES,
        name: "Crash Landing on You",
        poster: "https://image.tmdb.org/t/p/w500/poster2.jpg",
        background: undefined,
        description: "A romantic drama",
        releaseInfo: "2019",
        imdbRating: "8.7",
    });
});

test("should call TMDB discover API with correct filters", async () => {
    mockTMDBClient.discoverTv.mockResolvedValue({ results: [] });

    const provider = new TMDBCatalogProvider(mockTMDBClient);
    await provider.getCatalog("kdrama-popular", 0);

    expect(mockTMDBClient.discoverTv).toHaveBeenCalledWith(
        {
            language: "ko",
            genre: 18,
            sortBy: "popularity.desc",
            voteCountGte: 50,
        },
        1,
    );
});

test("should handle pagination correctly", async () => {
    mockTMDBClient.discoverTv.mockResolvedValue({ results: [] });

    const provider = new TMDBCatalogProvider(mockTMDBClient);
    await provider.getCatalog("kdrama-popular", 20); // skip 20 = page 2
    await provider.getCatalog("kdrama-popular", 40); // skip 40 = page 3

    expect(mockTMDBClient.discoverTv).toHaveBeenNthCalledWith(
        1,
        expect.any(Object),
        2,
    );
    expect(mockTMDBClient.discoverTv).toHaveBeenNthCalledWith(
        2,
        expect.any(Object),
        3,
    );
});

test("should skip shows without IMDB IDs", async () => {
    const mockTvShows: TMDBTvShow[] = [
        {
            id: 100,
            name: "Show with IMDB",
            original_language: "ko",
            poster_path: null,
            backdrop_path: null,
            overview: "",
            first_air_date: "2021-01-01",
            vote_average: 7.0,
        },
        {
            id: 101,
            name: "Show without IMDB",
            original_language: "ko",
            poster_path: null,
            backdrop_path: null,
            overview: "",
            first_air_date: "2022-01-01",
            vote_average: 8.0,
        },
    ];

    mockTMDBClient.discoverTv.mockResolvedValue({
        results: mockTvShows,
    });

    mockTMDBClient.getTvExternalIds
        .mockResolvedValueOnce({ imdb_id: "tt12345", tvdb_id: 111 })
        .mockResolvedValueOnce({ imdb_id: null, tvdb_id: 222 });

    const provider = new TMDBCatalogProvider(mockTMDBClient);
    const result = await provider.getCatalog("kdrama-popular", 0);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("tt12345");
});

test("should throw error for unknown catalog ID", async () => {
    const provider = new TMDBCatalogProvider(mockTMDBClient);

    await expect(provider.getCatalog("unknown-catalog", 0)).rejects.toThrow(
        "Unknown catalog: unknown-catalog",
    );
});

test("should handle API errors gracefully", async () => {
    const mockTvShows: TMDBTvShow[] = [
        {
            id: 100,
            name: "Test Show",
            original_language: "ko",
            poster_path: null,
            backdrop_path: null,
            overview: "",
            first_air_date: "2021-01-01",
            vote_average: 7.0,
        },
    ];

    mockTMDBClient.discoverTv.mockResolvedValue({
        results: mockTvShows,
    });

    mockTMDBClient.getTvExternalIds.mockRejectedValue(new Error("API Error"));

    const provider = new TMDBCatalogProvider(mockTMDBClient);
    const result = await provider.getCatalog("kdrama-popular", 0);

    // Should return empty array when all shows fail to map
    expect(result).toHaveLength(0);
});
