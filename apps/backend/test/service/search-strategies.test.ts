import {
    MovieSearchStrategy,
    CompleteSeriesSearchStrategy,
    SeasonPackSearchStrategy,
    EpisodeSearchStrategy,
} from "../../src/service/search-strategies";
import { IndexingContext } from "../../src/service/indexing-context";
import { IndexedTorrentRepository } from "../../src/service/repository";
import { IndexedImdbRepository } from "../../src/service/repository";
import { mockMediaInfo } from "./test-utils";
import { IndexedTorrent } from "../../src/model/indexed-torrent";

describe("Search Strategies", () => {
    let mockIndexingContext: IndexingContext;

    beforeEach(() => {
        const mockTorrentRepository = {} as IndexedTorrentRepository;
        const mockImdbRepository = {} as IndexedImdbRepository;
        mockIndexingContext = new IndexingContext(
            mockTorrentRepository,
            mockImdbRepository,
        );
    });

    describe("MovieSearchStrategy", () => {
        test("should return correct strategy name", () => {
            const strategy = new MovieSearchStrategy([], mockIndexingContext);
            expect(strategy.getName()).toBe("MovieSearchStrategy");
        });

        test("queues stale refresh without passing freshness metadata", async () => {
            const staleLastIndexedAt = new Date(0);
            const indexedTorrents: IndexedTorrent[] = [];
            const findIndexedTorrentsByImdbId = jest
                .fn()
                .mockResolvedValue(indexedTorrents);
            const getLastIndexedAt = jest
                .fn()
                .mockResolvedValue(staleLastIndexedAt);
            const isIndexFresh = jest.fn().mockReturnValue(false);
            const queueIndexing = jest.fn().mockResolvedValue([]);
            const indexedToEnrichedTorrents = jest.fn().mockReturnValue([]);
            const indexingContext = {
                findIndexedTorrentsByImdbId,
                getLastIndexedAt,
                isIndexFresh,
                queueIndexing,
                indexedToEnrichedTorrents,
            } as unknown as IndexingContext;
            const mediaInfo = mockMediaInfo();
            const strategy = new MovieSearchStrategy([], indexingContext);

            await strategy.searchTorrents(mediaInfo);

            expect(isIndexFresh).toHaveBeenCalledWith(
                staleLastIndexedAt,
                mediaInfo,
            );
            expect(queueIndexing).toHaveBeenCalledWith(
                "12345",
                mediaInfo,
                indexedTorrents,
                expect.any(Function),
            );
        });
    });

    describe("CompleteSeriesSearchStrategy", () => {
        test("should return correct strategy name", () => {
            const strategy = new CompleteSeriesSearchStrategy(
                [],
                mockIndexingContext,
            );
            expect(strategy.getName()).toBe("CompleteSeriesSearchStrategy");
        });
    });

    describe("SeasonPackSearchStrategy", () => {
        test("should return correct strategy name", () => {
            const strategy = new SeasonPackSearchStrategy(
                [],
                mockIndexingContext,
            );
            expect(strategy.getName()).toBe("SeasonPackSearchStrategy");
        });
    });

    describe("EpisodeSearchStrategy", () => {
        test("should return correct strategy name", () => {
            const strategy = new EpisodeSearchStrategy([], mockIndexingContext);
            expect(strategy.getName()).toBe("EpisodeSearchStrategy");
        });
    });
});
