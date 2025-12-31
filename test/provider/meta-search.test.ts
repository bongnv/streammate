import { MetaSearchProvider } from "../../src/provider/meta-search";
import { ContentType, MediaInfo } from "../../src/model/media-info";
import { Torrent } from "../../src/model/enriched-torrent";
import {
    TorrentSearchProvider,
    TorrentCacheProvider,
} from "../../src/provider/types";
import { createDefaultKeywordStrategyMap } from "../../src/provider/keyword-generator";
import { SearchType } from "../../src/common/types";

const mockSearchProvider: TorrentSearchProvider = {
    getName: () => "MockSearch",
    searchTorrents: jest.fn(),
};

const mockCacheProvider: TorrentCacheProvider = {
    getName: () => "MockCache",
    getCachedTorrents: jest.fn(),
};

beforeEach(() => {
    jest.clearAllMocks();
});

test("should fetch movie torrents from search providers", async () => {
    const mockTorrents: Torrent[] = [
        {
            hash: "hash1",
            name: "The Matrix 1999 1080p",
            size: 1000000,
            seeds: 10,
        },
    ];

    (mockSearchProvider.searchTorrents as jest.Mock).mockResolvedValue(
        mockTorrents,
    );

    const metaSearch = new MetaSearchProvider(
        [mockSearchProvider],
        [],
        createDefaultKeywordStrategyMap(),
    );
    const mediaInfo = new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt0133093",
    });

    const results = await metaSearch.fetchTorrents(SearchType.MOVIE, mediaInfo);

    expect(results.length).toBeGreaterThan(0);
    expect(mockSearchProvider.searchTorrents).toHaveBeenCalled();
});

test("should fetch torrents from cache providers", async () => {
    const mockTorrents: Torrent[] = [
        {
            hash: "hash2",
            name: "The Matrix 1999 2160p",
            size: 2000000,
            seeds: 5,
        },
    ];

    (mockCacheProvider.getCachedTorrents as jest.Mock).mockResolvedValue(
        mockTorrents,
    );

    const metaSearch = new MetaSearchProvider(
        [],
        [mockCacheProvider],
        createDefaultKeywordStrategyMap(),
    );
    const mediaInfo = new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt0133093",
    });

    const results = await metaSearch.fetchTorrents(SearchType.MOVIE, mediaInfo);

    expect(results.length).toBeGreaterThan(0);
    expect(mockCacheProvider.getCachedTorrents).toHaveBeenCalledWith(mediaInfo);
});

test("should handle provider errors gracefully", async () => {
    (mockSearchProvider.searchTorrents as jest.Mock).mockRejectedValue(
        new Error("Network error"),
    );

    const metaSearch = new MetaSearchProvider(
        [mockSearchProvider],
        [],
        createDefaultKeywordStrategyMap(),
    );
    const mediaInfo = new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt0133093",
    });

    const results = await metaSearch.fetchTorrents(SearchType.MOVIE, mediaInfo);

    expect(results).toEqual([]);
});

test("should filter torrents with mismatched titles", async () => {
    const mockTorrents: Torrent[] = [
        {
            hash: "hash3",
            name: "Different Movie 1999 1080p",
            size: 1000000,
            seeds: 10,
        },
    ];

    (mockSearchProvider.searchTorrents as jest.Mock).mockResolvedValue(
        mockTorrents,
    );

    const metaSearch = new MetaSearchProvider(
        [mockSearchProvider],
        [],
        createDefaultKeywordStrategyMap(),
    );
    const mediaInfo = new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt0133093",
    });

    const results = await metaSearch.fetchTorrents(SearchType.MOVIE, mediaInfo);

    expect(results).toEqual([]);
});
