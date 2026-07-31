import { Collection, Db } from "mongodb";
import { IndexedTorrent } from "../../../src/model/indexed-torrent";
import { IndexedTorrentRepository } from "../../../src/service/repository";
import { TorrentUpsertOperation } from "../../../src/service/repository/types";

describe("IndexedTorrentRepository", () => {
    test("should execute bulk writes in batches of 100", async () => {
        const collection = {
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as Collection<IndexedTorrent>;
        const db = {
            collection: jest.fn().mockReturnValue(collection),
        } as unknown as Db;
        const repository = new IndexedTorrentRepository(Promise.resolve(db));
        const operations = createBulkWriteOperations(250);

        await repository.bulkWrite(operations);

        expect(collection.bulkWrite).toHaveBeenCalledTimes(3);
        // Each batch should be translated to MongoDB updateOne ops
        expect(collection.bulkWrite).toHaveBeenNthCalledWith(
            1,
            expect.arrayContaining([
                expect.objectContaining({ updateOne: expect.any(Object) }),
            ]),
        );
        expect(collection.bulkWrite).toHaveBeenNthCalledWith(
            2,
            expect.arrayContaining([
                expect.objectContaining({ updateOne: expect.any(Object) }),
            ]),
        );
        expect(collection.bulkWrite).toHaveBeenNthCalledWith(
            3,
            expect.arrayContaining([
                expect.objectContaining({ updateOne: expect.any(Object) }),
            ]),
        );
        // Verify batch sizes
        const calls = (collection.bulkWrite as jest.Mock).mock.calls;
        expect(calls[0][0]).toHaveLength(100);
        expect(calls[1][0]).toHaveLength(100);
        expect(calls[2][0]).toHaveLength(50);
    });

    test("should translate TorrentUpsertOperation to MongoDB updateOne format", async () => {
        const collection = {
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as Collection<IndexedTorrent>;
        const db = {
            collection: jest.fn().mockReturnValue(collection),
        } as unknown as Db;
        const repository = new IndexedTorrentRepository(Promise.resolve(db));
        const updatedAt = new Date("2026-01-01T00:00:00.000Z");
        const operations = createBulkWriteOperations(1, updatedAt);

        await repository.bulkWrite(operations);

        expect(collection.bulkWrite).toHaveBeenCalledWith([
            {
                updateOne: {
                    filter: { _id: "hash-0" },
                    update: {
                        $set: { seeders: 0, updatedAt },
                        $setOnInsert: {
                            size: 1000,
                            name: "Torrent.0",
                            imdbId: 12345,
                        },
                    },
                    upsert: true,
                },
            },
        ]);
    });

    test("should skip bulk write when there are no operations", async () => {
        const collection = {
            bulkWrite: jest.fn().mockResolvedValue(undefined),
        } as unknown as Collection<IndexedTorrent>;
        const db = {
            collection: jest.fn().mockReturnValue(collection),
        } as unknown as Db;
        const repository = new IndexedTorrentRepository(Promise.resolve(db));

        await repository.bulkWrite([]);

        expect(collection.bulkWrite).not.toHaveBeenCalled();
    });

    test("should mark cached torrents with a normalized timestamp", async () => {
        const collection = {
            updateMany: jest.fn().mockResolvedValue(undefined),
        } as unknown as Collection<IndexedTorrent>;
        const db = {
            collection: jest.fn().mockReturnValue(collection),
        } as unknown as Db;
        const repository = new IndexedTorrentRepository(Promise.resolve(db));
        const lastCachedAt = new Date("2026-06-09T00:00:00.000Z");

        await repository.markLastCachedAt(
            ["ABCDEF", "abcdef", "123456"],
            lastCachedAt,
        );

        expect(collection.updateMany).toHaveBeenCalledWith(
            { _id: { $in: ["abcdef", "123456"] } },
            { $set: { lastCachedAt } },
        );
    });

    test("should retry failed bulk write batches with exponential backoff", async () => {
        const collection = {
            bulkWrite: jest
                .fn()
                .mockRejectedValueOnce(new Error("Too many requests"))
                .mockRejectedValueOnce(new Error("Too many requests"))
                .mockResolvedValueOnce(undefined),
        } as unknown as Collection<IndexedTorrent>;
        const db = {
            collection: jest.fn().mockReturnValue(collection),
        } as unknown as Db;
        const repository = new IndexedTorrentRepository(Promise.resolve(db));
        const operations = createBulkWriteOperations(1);
        const warnSpy = jest
            .spyOn(console, "warn")
            .mockImplementation(() => undefined);
        const setTimeoutSpy = jest
            .spyOn(global, "setTimeout")
            .mockImplementation(((callback: () => void) => {
                callback();
                return {} as NodeJS.Timeout;
            }) as typeof setTimeout);

        try {
            await repository.bulkWrite(operations);

            expect(collection.bulkWrite).toHaveBeenCalledTimes(3);
            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(setTimeoutSpy).toHaveBeenNthCalledWith(
                1,
                expect.any(Function),
                500,
            );
            expect(setTimeoutSpy).toHaveBeenNthCalledWith(
                2,
                expect.any(Function),
                1000,
            );
        } finally {
            warnSpy.mockRestore();
            setTimeoutSpy.mockRestore();
        }
    });
});

function createBulkWriteOperations(
    count: number,
    updatedAt: Date = new Date("2026-01-01T00:00:00.000Z"),
): TorrentUpsertOperation[] {
    return Array.from({ length: count }, (_, index) => ({
        hash: `hash-${index}`,
        mutableFields: {
            seeders: index,
            updatedAt,
        },
        insertFields: {
            size: 1000,
            name: `Torrent.${index}`,
            imdbId: 12345,
        },
    }));
}
