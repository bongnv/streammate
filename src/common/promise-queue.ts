/**
 * Lightweight Promise-based queue with concurrency control.
 * Replaces the async.queue library to reduce bundle size.
 *
 * @example
 * ```typescript
 * const queue = new PromiseQueue<number>(1);
 * const result = await queue.push(async () => {
 *   return await fetchData();
 * });
 * ```
 */
export class PromiseQueue<T> {
    private readonly concurrency: number;
    private running = 0;
    private queue: Array<{
        task: () => Promise<T>;
        resolve: (value: T) => void;
        reject: (error: unknown) => void;
    }> = [];

    constructor(concurrency: number = 1) {
        this.concurrency = concurrency;
    }

    /**
     * Add a task to the queue and return a promise that resolves when the task completes.
     */
    push(task: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
            this.queue.push({ task, resolve, reject });
            this.process();
        });
    }

    private async process(): Promise<void> {
        if (this.running >= this.concurrency || this.queue.length === 0) {
            return;
        }

        this.running++;
        const item = this.queue.shift();

        if (item) {
            try {
                const result = await item.task();
                item.resolve(result);
            } catch (error) {
                item.reject(error);
            } finally {
                this.running--;
                this.process();
            }
        }
    }

    /**
     * Get the current queue length (pending tasks).
     */
    get length(): number {
        return this.queue.length;
    }
}

/**
 * Generic keyed promise queue with deduplication.
 * Jobs with the same key are deduplicated - only the latest task is kept.
 * Multiple callers can wait for the same keyed job to complete and receive the result.
 *
 * @example
 * ```typescript
 * const queue = new KeyedPromiseQueue<string, number>();
 *
 * const result = await queue.push("key1", async () => {
 *   return 42;
 * });
 * ```
 */
export class KeyedPromiseQueue<TKey extends string, TResult = void> {
    private pendingTasks = new Map<TKey, () => Promise<TResult>>();
    private processingQueue = new PromiseQueue<void>(1);
    private processingKey: TKey | null = null;
    private completionPromises = new Map<
        TKey,
        { resolve: (value: TResult) => void; reject: (error: Error) => void }[]
    >();

    /**
     * Push a task for processing with a key.
     * If a task with the same key already exists or is currently being processed,
     * it will be replaced with the new task (if pending) or the caller will wait for
     * the current processing to complete.
     * Returns a promise that resolves with the task result when the task completes.
     */
    public push(key: TKey, task: () => Promise<TResult>): Promise<TResult> {
        return new Promise((resolve, reject) => {
            const isCurrentlyProcessing = this.processingKey === key;
            const existingTask = this.pendingTasks.get(key);

            if (isCurrentlyProcessing) {
                console.debug(
                    `Task for ${key} is currently being processed - waiting for result`,
                );
            } else if (existingTask) {
                console.debug(
                    `Deduplicating task for ${key} - replacing with latest task`,
                );
                this.pendingTasks.set(key, task);
            } else {
                console.debug(`Enqueuing task for ${key}`);
                this.pendingTasks.set(key, task);
                this.scheduleTask(key);
            }

            // Register this caller as a waiter for the task result
            if (!this.completionPromises.has(key)) {
                this.completionPromises.set(key, []);
            }
            this.completionPromises.get(key)!.push({ resolve, reject });
        });
    }

    private scheduleTask(key: TKey): void {
        this.processingQueue.push(async () => {
            const task = this.pendingTasks.get(key);
            if (!task) return;

            this.pendingTasks.delete(key);
            this.processingKey = key;

            try {
                console.debug(`Processing task for ${key}`);
                const result = await task();

                const waiters = this.completionPromises.get(key) || [];
                waiters.forEach((waiter) => waiter.resolve(result));
                this.completionPromises.delete(key);
            } catch (error) {
                console.error(`Error processing task for ${key}:`, error);

                const waiters = this.completionPromises.get(key) || [];
                waiters.forEach((waiter) =>
                    waiter.reject(
                        error instanceof Error
                            ? error
                            : new Error(String(error)),
                    ),
                );
                this.completionPromises.delete(key);
            } finally {
                this.processingKey = null;
            }
        });
    }
}
