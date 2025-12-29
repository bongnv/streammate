import { IndexedTorrent } from "../model/indexed-torrent";
import { MediaInfo } from "../model/media-info";

/**
 * Represents a single indexing job in the queue
 */
export type IndexingJob = {
    indexKey: string;
    mediaInfo: MediaInfo;
    indexedTorrents: IndexedTorrent[];
};

/**
 * In-memory queue for managing indexing jobs with deduplication.
 * Ensures that:
 * - Only one job per indexKey runs at a time
 * - Duplicate jobs for the same indexKey are merged
 * - Jobs are processed in order
 * - Proper error handling and recovery
 */
export class IndexingQueue {
    private queue: IndexingJob[] = [];
    private processing = false;
    private activeJobs = new Set<string>(); // Track which indexKeys are currently being processed
    private jobCallbacks = new Map<
        string,
        (job: IndexingJob) => Promise<void>
    >();
    private jobCompletionPromises = new Map<
        string,
        { resolve: () => void; reject: (error: Error) => void }[]
    >(); // Track waiting promises for each indexKey

    /**
     * Enqueue a job for processing.
     * If a job for the same indexKey already exists, it will be updated with the latest data.
     */
    public enqueue(job: IndexingJob): void {
        const existingIndex = this.queue.findIndex(
            (j) => j.indexKey === job.indexKey,
        );

        if (existingIndex !== -1) {
            // Job already in queue - update it with latest data
            console.debug(
                `Deduplicating job for ${job.indexKey} - updating with latest data`,
            );
            this.queue[existingIndex] = job;
        } else {
            // New job - add to queue
            console.debug(`Enqueuing job for ${job.indexKey}`);
            this.queue.push(job);
        }

        this.processNext();
    }

    /**
     * Register a callback to handle job execution.
     * The callback should execute the actual indexing logic.
     */
    public onJob(callback: (job: IndexingJob) => Promise<void>): void {
        this.jobCallbacks.set("default", callback);
    }

    /**
     * Process the next job in the queue.
     * Ensures only one job runs at a time per indexKey, and proper error handling.
     */
    private async processNext(): Promise<void> {
        if (this.processing || this.queue.length === 0) {
            return;
        }

        this.processing = true;

        try {
            while (this.queue.length > 0) {
                const job = this.queue.shift()!;

                // Skip if this indexKey is already being processed
                if (this.activeJobs.has(job.indexKey)) {
                    console.debug(
                        `Job for ${job.indexKey} already in progress - requeuing`,
                    );
                    this.queue.unshift(job);
                    break;
                }

                this.activeJobs.add(job.indexKey);

                try {
                    const callback = this.jobCallbacks.get("default");
                    if (callback) {
                        console.debug(`Processing job for ${job.indexKey}`);
                        await callback(job);
                        console.debug(`Completed job for ${job.indexKey}`);
                    }
                } catch (error) {
                    console.error(
                        `Error processing job for ${job.indexKey}:`,
                        error,
                    );
                    // Reject waiting promises on error
                    const waiters =
                        this.jobCompletionPromises.get(job.indexKey) || [];
                    waiters.forEach((waiter) =>
                        waiter.reject(
                            error instanceof Error
                                ? error
                                : new Error(String(error)),
                        ),
                    );
                    this.jobCompletionPromises.delete(job.indexKey);
                } finally {
                    this.activeJobs.delete(job.indexKey);
                    // Resolve all waiting promises for this job
                    const waiters =
                        this.jobCompletionPromises.get(job.indexKey) || [];
                    waiters.forEach((waiter) => waiter.resolve());
                    this.jobCompletionPromises.delete(job.indexKey);
                }
            }
        } finally {
            this.processing = false;

            // If new jobs were added while processing, continue
            if (this.queue.length > 0) {
                this.processNext();
            }
        }
    }

    /**
     * Wait for a specific job to complete by indexKey.
     * Resolves when the job is done processing.
     */
    public async waitForJob(indexKey: string): Promise<void> {
        return new Promise((resolve, reject) => {
            // If the job is not currently queued or being processed, it may already be done
            if (
                !this.activeJobs.has(indexKey) &&
                !this.queue.some((j) => j.indexKey === indexKey)
            ) {
                resolve();
                return;
            }

            // Add this promise to the waiters for this indexKey
            if (!this.jobCompletionPromises.has(indexKey)) {
                this.jobCompletionPromises.set(indexKey, []);
            }
            this.jobCompletionPromises.get(indexKey)!.push({ resolve, reject });
        });
    }
}
