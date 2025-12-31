import {
    MovieSearchStrategy,
    CompleteSeriesSearchStrategy,
    SeasonPackSearchStrategy,
    EpisodeSearchStrategy,
} from "../../src/service/search-strategies";
import { IndexingContext } from "../../src/service/indexing-context";
import { IndexedTorrentRepository } from "../../src/service/repository";
import { IndexedImdbRepository } from "../../src/service/repository";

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
