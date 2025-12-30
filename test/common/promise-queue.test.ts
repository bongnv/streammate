import {
    PromiseQueue,
    KeyedPromiseQueue,
} from "../../src/common/promise-queue";

describe("PromiseQueue", () => {
    test("should execute tasks with concurrency limit", async () => {
        const queue = new PromiseQueue<number>(1);
        const executionOrder: number[] = [];
        let running = 0;
        let maxConcurrent = 0;

        const createTask = (id: number, delay: number) => async () => {
            running++;
            maxConcurrent = Math.max(maxConcurrent, running);
            executionOrder.push(id);
            await new Promise((resolve) => setTimeout(resolve, delay));
            running--;
            return id;
        };

        const results = await Promise.all([
            queue.push(createTask(1, 50)),
            queue.push(createTask(2, 30)),
            queue.push(createTask(3, 20)),
        ]);

        expect(results).toEqual([1, 2, 3]);
        expect(maxConcurrent).toBe(1);
        expect(executionOrder).toEqual([1, 2, 3]);
    });

    test("should handle task errors", async () => {
        const queue = new PromiseQueue<number>(1);

        const errorTask = async () => {
            throw new Error("Task failed");
        };

        await expect(queue.push(errorTask)).rejects.toThrow("Task failed");
    });

    test("should report queue length", async () => {
        const queue = new PromiseQueue<number>(1);

        const slowTask = async () => {
            await new Promise((resolve) => setTimeout(resolve, 100));
            return 1;
        };

        queue.push(slowTask);
        queue.push(slowTask);
        queue.push(slowTask);

        expect(queue.length).toBe(2); // First task is processing, 2 are queued
    });
});

describe("KeyedPromiseQueue", () => {
    test("should deduplicate pending tasks with same key", async () => {
        const queue = new KeyedPromiseQueue<string, number>();
        const executedTasks: string[] = [];

        // Block the internal queue so tasks stay pending
        const firstKey = "blocking-key";
        let unblock: ((value: void) => void) | undefined;
        const blockingPromise = queue.push(firstKey, async () => {
            await new Promise<void>((resolve) => {
                unblock = resolve;
            });
            return 0;
        });

        // Now push multiple tasks with the same key while queue is blocked
        const task1 = async () => {
            executedTasks.push("task1");
            return 1;
        };

        const task2 = async () => {
            executedTasks.push("task2");
            return 2;
        };

        const promise1 = queue.push("key1", task1);
        const promise2 = queue.push("key1", task2); // Should replace task1 since it's pending

        // Unblock the queue
        if (unblock) {
            unblock();
        }
        await blockingPromise;

        const [result1, result2] = await Promise.all([promise1, promise2]);

        // Both promises should get result from task2 (the replacement)
        expect(result1).toBe(2);
        expect(result2).toBe(2);
        // Only task2 should have executed (task1 was replaced)
        expect(executedTasks).toEqual(["task2"]);
    });

    test("should allow multiple waiters for same key", async () => {
        const queue = new KeyedPromiseQueue<string, number>();
        let executionCount = 0;

        const task = async () => {
            executionCount++;
            await new Promise((resolve) => setTimeout(resolve, 50));
            return 42;
        };

        // Multiple push calls with the same key and task
        // All callers should receive the result
        const promise1 = queue.push("key1", task);
        const promise2 = queue.push("key1", task);
        const promise3 = queue.push("key1", task);

        const [result1, result2, result3] = await Promise.all([
            promise1,
            promise2,
            promise3,
        ]);

        expect(result1).toBe(42);
        expect(result2).toBe(42);
        expect(result3).toBe(42);
        // Note: executionCount may be 1 or 2 depending on timing
        // If all pushes happen before task1 starts, it's 1 (deduplicated)
        // If task1 starts before push2/push3, those queue separately
        expect(executionCount).toBeGreaterThanOrEqual(1);
        expect(executionCount).toBeLessThanOrEqual(2);
    });

    test("should handle task errors for all waiters", async () => {
        const queue = new KeyedPromiseQueue<string, number>();

        const errorTask = async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            throw new Error("Task failed");
        };

        const promise1 = queue.push("key1", errorTask);
        const promise2 = queue.push("key1", errorTask);

        await expect(promise1).rejects.toThrow("Task failed");
        await expect(promise2).rejects.toThrow("Task failed");
    });

    test("should process different keys independently", async () => {
        const queue = new KeyedPromiseQueue<string, number>();

        const task1 = async () => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            return 1;
        };

        const task2 = async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            return 2;
        };

        const [result1, result2] = await Promise.all([
            queue.push("key1", task1),
            queue.push("key2", task2),
        ]);

        expect(result1).toBe(1);
        expect(result2).toBe(2);
    });

    test("should wait for currently processing task instead of enqueuing duplicate", async () => {
        const queue = new KeyedPromiseQueue<string, number>();
        const executedTasks: string[] = [];

        const task1 = async () => {
            executedTasks.push("task1");
            await new Promise((resolve) => setTimeout(resolve, 50));
            return 1;
        };

        const task2 = async () => {
            executedTasks.push("task2");
            return 2;
        };

        // Start task1
        const promise1 = queue.push("key1", task1);

        // Wait a bit to ensure task1 is being processed
        await new Promise((resolve) => setTimeout(resolve, 10));

        // Push task2 with same key while task1 is processing
        // This should wait for task1 to complete, not enqueue task2
        const promise2 = queue.push("key1", task2);

        const [result1, result2] = await Promise.all([promise1, promise2]);

        // Both should get result from task1 (the one that was processing)
        expect(result1).toBe(1);
        expect(result2).toBe(1);
        // Only task1 should have executed
        expect(executedTasks).toEqual(["task1"]);
    });
});
