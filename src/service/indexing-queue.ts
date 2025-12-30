import { IndexedTorrent } from "../model/indexed-torrent";
import { MediaInfo } from "../model/media-info";
import { PromiseQueue } from "../common/promise-queue";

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
    private pendingJobs = new Map<string, IndexingJob>(); // Deduplicate by indexKey
    private processingQueue = new PromiseQueue<void>(1); // Process one job at a time
    private processingJob: string | null = null; // Currently processing job
    private jobCallback?: (job: IndexingJob) => Promise<void>;
    private jobCompletionPromises = new Map<
        string,
        { resolve: () => void; reject: (error: Error) => void }[]
    >(); // Track waiting promises for each indexKey

    /**
     * Enqueue a job for processing.
     * If a job for the same indexKey already exists, it will be updated with the latest data.
     */
    public enqueue(job: IndexingJob): void {
        const existingJob = this.pendingJobs.get(job.indexKey);

        if (existingJob) {
            // Job already in queue - update it with latest data
            console.debug(
                `Deduplicating job for ${job.indexKey} - updating with latest data`,
            );
            this.pendingJobs.set(job.indexKey, job);
        } else {
            // New job - add to queue
            console.debug(`Enqueuing job for ${job.indexKey}`);
            this.pendingJobs.set(job.indexKey, job);
            this.scheduleJob(job.indexKey);
        }
    }

    /**
     * Register a callback to handle job execution.
     * The callback should execute the actual indexing logic.
     */
    public onJob(callback: (job: IndexingJob) => Promise<void>): void {
        this.jobCallback = callback;
    }

    /**
     * Schedule a job for processing using the PromiseQueue.
     */
    private scheduleJob(indexKey: string): void {
        this.processingQueue.push(async () => {
            const job = this.pendingJobs.get(indexKey);
            if (!job) {
                // Job may have been merged or cancelled
                return;
            }

            // Remove from pending and mark as processing
            this.pendingJobs.delete(indexKey);
            this.processingJob = indexKey;

            try {
                if (this.jobCallback) {
                    console.debug(`Processing job for ${indexKey}`);
                    await this.jobCallback(job);
                }

                // Resolve all waiting promises for this job
                const waiters = this.jobCompletionPromises.get(indexKey) || [];
                waiters.forEach((waiter) => waiter.resolve());
                this.jobCompletionPromises.delete(indexKey);
            } catch (error) {
                console.error(`Error processing job for ${indexKey}:`, error);

                // Reject waiting promises on error
                const waiters = this.jobCompletionPromises.get(indexKey) || [];
                waiters.forEach((waiter) =>
                    waiter.reject(
                        error instanceof Error
                            ? error
                            : new Error(String(error)),
                    ),
                );
                this.jobCompletionPromises.delete(indexKey);
            } finally {
                this.processingJob = null;
            }
        });
    }

    /**
     * Wait for a specific job to complete by indexKey.
     * Resolves when the job is done processing.
     * If the job is not currently pending or processing, resolves immediately.
     */
    public async waitForJob(indexKey: string): Promise<void> {
        return new Promise((resolve, reject) => {
            // If the job is currently processing, wait for it
            if (this.processingJob === indexKey) {
                if (!this.jobCompletionPromises.has(indexKey)) {
                    this.jobCompletionPromises.set(indexKey, []);
                }
                this.jobCompletionPromises
                    .get(indexKey)!
                    .push({ resolve, reject });
                return;
            }

            // If the job is pending, wait for it
            if (this.pendingJobs.has(indexKey)) {
                if (!this.jobCompletionPromises.has(indexKey)) {
                    this.jobCompletionPromises.set(indexKey, []);
                }
                this.jobCompletionPromises
                    .get(indexKey)!
                    .push({ resolve, reject });
                return;
            }

            // Job not found - it's either completed or never existed
            resolve();
        });
    }
}
