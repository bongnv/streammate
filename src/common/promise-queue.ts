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
