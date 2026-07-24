import { MetaSearchProvider } from "../../src/provider/meta-search";
import { createDefaultKeywordStrategyConfig } from "../../src/provider/keyword-generator";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { TorrentSearchProvider } from "../../src/provider/types";
import { Torrent } from "../../src/model/enriched-torrent";

const mockFetch = jest.fn();
global.fetch = mockFetch;

function makeMediaInfo(imdbCode = "tt0959621"): MediaInfo {
    return new MediaInfo({ contentType: ContentType.MOVIE, imdbCode });
}

function cinemetaResponse(meta: object | null) {
    return {
        ok: true,
        json: async () => (meta === null ? {} : { meta }),
    } as unknown as Response;
}

function makeSearchProvider(torrents: Torrent[] = []): TorrentSearchProvider {
    return {
        getName: () => "MockProvider",
        searchTorrents: jest.fn().mockResolvedValue(torrents),
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

test("returns empty array when Cinemeta meta object is missing", async () => {
    mockFetch.mockResolvedValue(cinemetaResponse(null));

    const provider = new MetaSearchProvider(
        [makeSearchProvider()],
        [],
        createDefaultKeywordStrategyConfig(),
    );

    const result = await provider.fetchMovieTorrents(makeMediaInfo());

    expect(result).toEqual([]);
});

test("returns empty array when Cinemeta request throws", async () => {
    mockFetch.mockRejectedValue(new Error("Network error"));

    const provider = new MetaSearchProvider(
        [makeSearchProvider()],
        [],
        createDefaultKeywordStrategyConfig(),
    );

    const result = await provider.fetchMovieTorrents(makeMediaInfo());

    expect(result).toEqual([]);
});

test("does not call search providers when meta lookup fails", async () => {
    mockFetch.mockResolvedValue(cinemetaResponse(null));

    const searchProvider = makeSearchProvider();
    const provider = new MetaSearchProvider(
        [searchProvider],
        [],
        createDefaultKeywordStrategyConfig(),
    );

    await provider.fetchMovieTorrents(makeMediaInfo());

    expect(searchProvider.searchTorrents).not.toHaveBeenCalled();
});

test("returns torrents when Cinemeta responds correctly", async () => {
    mockFetch.mockResolvedValue(
        cinemetaResponse({ name: "Breaking Bad", year: 2008 }),
    );

    const torrent: Torrent = {
        hash: "abc123def456abc123def456abc123def456abc1",
        name: "Breaking Bad (2008)",
        size: 1_000_000_000,
        seeds: 100,
    };
    const searchProvider = makeSearchProvider([torrent]);
    const provider = new MetaSearchProvider(
        [searchProvider],
        [],
        createDefaultKeywordStrategyConfig(),
    );

    const result = await provider.fetchMovieTorrents(
        makeMediaInfo("tt0903747"),
    );

    expect(result.length).toBeGreaterThan(0);
    expect(searchProvider.searchTorrents).toHaveBeenCalled();
});
