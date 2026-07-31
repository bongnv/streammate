import { TMDBClient } from "../../src/client/tmdb-client";
import { AppError } from "../../src/common/error";
import { ParsedMediaInfoRequest } from "../../src/common/utils";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { MediaInfoResolver } from "../../src/service/media-info-resolver";

const mockTMDBClient = {
    getMovieExternalIds: jest.fn(),
    getTvExternalIds: jest.fn(),
} as unknown as jest.Mocked<TMDBClient>;

beforeEach(() => {
    jest.clearAllMocks();
});

test("returns IMDb MediaInfo without TMDB lookup", async () => {
    const mediaInfo = new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt0133093",
    });
    const request: ParsedMediaInfoRequest = {
        source: "imdb",
        mediaInfo,
    };

    const resolver = new MediaInfoResolver(mockTMDBClient);
    await expect(resolver.resolve(request)).resolves.toBe(mediaInfo);
    expect(mockTMDBClient.getMovieExternalIds).not.toHaveBeenCalled();
    expect(mockTMDBClient.getTvExternalIds).not.toHaveBeenCalled();
});

test("resolves TMDB movie IDs to IMDb MediaInfo", async () => {
    mockTMDBClient.getMovieExternalIds.mockResolvedValue({
        imdb_id: "tt0133093",
        tvdb_id: null,
    });

    const resolver = new MediaInfoResolver(mockTMDBClient);
    const mediaInfo = await resolver.resolve({
        source: "tmdb",
        contentType: ContentType.MOVIE,
        tmdbId: 603,
        season: "0",
        episode: "0",
        originalId: "tmdb:603",
    });

    expect(mockTMDBClient.getMovieExternalIds).toHaveBeenCalledWith(603);
    expect(mediaInfo.contentType).toBe(ContentType.MOVIE);
    expect(mediaInfo.imdbCode).toBe("tt0133093");
    expect(mediaInfo.imdbId).toBe(133093);
    expect(mediaInfo.season).toBe(0);
    expect(mediaInfo.episode).toBe(0);
});

test("resolves TMDB series IDs to IMDb MediaInfo and preserves episode", async () => {
    mockTMDBClient.getTvExternalIds.mockResolvedValue({
        imdb_id: "tt0944947",
        tvdb_id: 121361,
    });

    const resolver = new MediaInfoResolver(mockTMDBClient);
    const mediaInfo = await resolver.resolve({
        source: "tmdb",
        contentType: ContentType.SERIES,
        tmdbId: 1399,
        season: "2",
        episode: "10",
        originalId: "tmdb:1399:2:10",
    });

    expect(mockTMDBClient.getTvExternalIds).toHaveBeenCalledWith(1399);
    expect(mediaInfo.contentType).toBe(ContentType.SERIES);
    expect(mediaInfo.imdbCode).toBe("tt0944947");
    expect(mediaInfo.imdbId).toBe(944947);
    expect(mediaInfo.season).toBe(2);
    expect(mediaInfo.episode).toBe(10);
});

test("throws when TMDB has no IMDb external ID", async () => {
    mockTMDBClient.getMovieExternalIds.mockResolvedValue({
        imdb_id: null,
        tvdb_id: null,
    });

    const resolver = new MediaInfoResolver(mockTMDBClient);

    await expect(
        resolver.resolve({
            source: "tmdb",
            contentType: ContentType.MOVIE,
            tmdbId: 1,
            season: "0",
            episode: "0",
            originalId: "tmdb:1",
        }),
    ).rejects.toThrow(
        expect.objectContaining({
            status: 404,
        }) as AppError,
    );
});

test("propagates TMDB lookup failures for tmdb requests", async () => {
    mockTMDBClient.getMovieExternalIds.mockRejectedValue(
        new Error("Missing TMDB API key"),
    );

    const resolver = new MediaInfoResolver(mockTMDBClient);

    await expect(
        resolver.resolve({
            source: "tmdb",
            contentType: ContentType.MOVIE,
            tmdbId: 603,
            season: "0",
            episode: "0",
            originalId: "tmdb:603",
        }),
    ).rejects.toThrow("Missing TMDB API key");
});
