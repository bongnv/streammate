import { IndexingQueue, IndexingJob } from "../../src/service/indexing-queue";
import { mockMediaInfo } from "./test-utils";

describe("IndexingQueue", () => {
    let queue: IndexingQueue;

    beforeEach(() => {
        queue = new IndexingQueue();
    });

    describe("job enqueue and execution", () => {
        test("should execute a single job", async () => {
            const processedKeys: string[] = [];

            queue.onJob(async (job: IndexingJob) => {
                processedKeys.push(job.indexKey);
            });

            const job: IndexingJob = {
                indexKey: "test-key",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            };

            queue.enqueue(job);
            await queue.waitForJob("test-key");

            expect(processedKeys).toEqual(["test-key"]);
        });

        test("should deduplicate jobs for the same indexKey", async () => {
            const processedKeys: string[] = [];

            queue.onJob(async () => {
                // Add delay to ensure deduplication happens
                await new Promise((resolve) => setTimeout(resolve, 10));
                processedKeys.push("test-key");
            });

            queue.enqueue({
                indexKey: "test-key",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            // Enqueue again immediately - should be deduplicated
            queue.enqueue({
                indexKey: "test-key",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            await queue.waitForJob("test-key");

            // Should only process once despite two enqueues
            expect(processedKeys).toEqual(["test-key"]);
        });

        test("should process different indexKeys sequentially", async () => {
            const processingOrder: string[] = [];

            queue.onJob(async (job: IndexingJob) => {
                processingOrder.push(`start-${job.indexKey}`);
                await new Promise((resolve) => setTimeout(resolve, 10));
                processingOrder.push(`end-${job.indexKey}`);
            });

            queue.enqueue({
                indexKey: "key1",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            queue.enqueue({
                indexKey: "key2",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            await queue.waitForJob("key1");
            await queue.waitForJob("key2");

            expect(processingOrder).toEqual([
                "start-key1",
                "end-key1",
                "start-key2",
                "end-key2",
            ]);
        });
    });

    describe("waitForJob", () => {
        test("should resolve immediately if job already completed", async () => {
            queue.onJob(async () => {
                // no-op
            });

            queue.enqueue({
                indexKey: "test-key",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            await queue.waitForJob("test-key");

            // Second wait should resolve immediately
            const startTime = Date.now();
            await queue.waitForJob("test-key");
            const elapsed = Date.now() - startTime;

            expect(elapsed).toBeLessThan(50); // Should be nearly instant
        });

        test("should handle multiple waiters for same job", async () => {
            const resolvedWaiters: string[] = [];

            queue.onJob(async () => {
                await new Promise((resolve) => setTimeout(resolve, 20));
            });

            queue.enqueue({
                indexKey: "test-key",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            const promise1 = queue.waitForJob("test-key").then(() => {
                resolvedWaiters.push("waiter1");
            });

            const promise2 = queue.waitForJob("test-key").then(() => {
                resolvedWaiters.push("waiter2");
            });

            await Promise.all([promise1, promise2]);

            expect(resolvedWaiters).toHaveLength(2);
        });

        test("should reject waiting promises on job error", async () => {
            queue.onJob(async () => {
                throw new Error("Test error");
            });

            queue.enqueue({
                indexKey: "error-key",
                mediaInfo: mockMediaInfo(),
                indexedTorrents: [],
            });

            // Suppress console errors
            const consoleErrorSpy = jest
                .spyOn(console, "error")
                .mockImplementation();

            const waitPromise = queue.waitForJob("error-key");

            await expect(waitPromise).rejects.toThrow("Test error");

            consoleErrorSpy.mockRestore();
        });
    });

    describe("job deduplication", () => {
        test("should use latest job data when deduplicating", async () => {
            const jobsProcessed: IndexingJob[] = [];

            queue.onJob(async (processedJob: IndexingJob) => {
                // Add delay to ensure deduplication happens
                await new Promise((resolve) => setTimeout(resolve, 10));
                jobsProcessed.push(processedJob);
            });

            const mediaInfo1 = mockMediaInfo();
            const mediaInfo2 = mockMediaInfo();

            queue.enqueue({
                indexKey: "test-key",
                mediaInfo: mediaInfo1,
                indexedTorrents: [],
            });

            // Enqueue again immediately - should replace first job
            queue.enqueue({
                indexKey: "test-key",
                mediaInfo: mediaInfo2,
                indexedTorrents: [],
            });

            await queue.waitForJob("test-key");

            expect(jobsProcessed).toHaveLength(1);
            expect(jobsProcessed[0].mediaInfo).toEqual(mediaInfo2);
        });
    });
});
