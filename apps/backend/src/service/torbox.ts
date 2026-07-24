import { HttpClient } from "../common/http-client";
import {
    CACHE_CHECK_BATCH_SIZE,
    FILE_SIZE_MAX,
    FILE_SIZE_MIN,
    MAX_4K_HDR_RESULTS,
    MAX_4K_RESULTS,
    MAX_CACHE_CHECK_BATCHES,
    MAX_STREAM_RESULTS,
    MY_TORRENTS_CACHE_DURATION,
    RESOLUTION_4K,
    TORBOX_REQUEST_TIMEOUT,
} from "../common/constants";
import {
    EnrichedTorrent,
    Torrent,
    VideoColor,
} from "../model/enriched-torrent";
import { CachedFile, StreamInfo } from "../model/stream";
import { parseMetadata } from "./torrent-parser";
import { CacheTorrentResult, DebridCacheService, DebridService } from "./types";
import { TorrentDownloadingError } from "../common/error";
import { TorrentCacheProvider } from "../provider/types";
import { MediaInfo } from "../model/media-info";
import { IndexedTorrentRepository } from "./repository";
import { compareTorrent } from "./torrent-filter";

const MEDIA_CONTAINERS: string[] = ["mkv", "mk3d", "mp4", "m4v", "mov", "avi"];

// Patterns that yield both a season and an episode number (capture groups 1, 2).
const SEASON_EPISODE_PATTERNS: RegExp[] = [
    /(?:\b|_)S(\d{1,2})E(\d{1,3})(?:\b|_)/i,
    /\b(\d{1,2})[-x](\d{1,3})\b/i,
    /\bSeason\s+(\d{1,2})\s+Episode\s+(\d{1,3})\b/i,
];

// Pattern that yields only an episode number (capture group 1). Requires an
// explicit "E" prefix so it never matches stray digits such as years or codecs.
const EPISODE_ONLY_PATTERN = /(?:\b|_)E(\d{1,3})(?:\b|_)/i;

// Pattern that yields only a season number (capture group 1), used to derive the
// season for files whose name carries just an episode tag (e.g. season packs
// where "Sxx" lives in the parent folder).
const SEASON_ONLY_PATTERN = /(?:\b|_)S(\d{1,2})(?:\b|_)/i;

interface EpisodeMatch {
    season: number;
    episode: number;
}

type TorBoxTorrent = {
    id: number;
    hash: string;
    name: string;
    size: number;
    download_state: string;
    download_finished: boolean;
    download_present: boolean;
    files: CachedFile[];
};

interface TorBoxAPIResponse<T> {
    success: boolean;
    data: T;
}

interface TorBoxCreateTorrentResponse {
    torrent_id: number;
}

interface TorBoxCheckCachedItem {
    hash: string;
    files: CachedFile[];
}

type QualityBuckets<T extends EnrichedTorrent> = {
    hdr4k: T[];
    sdr4k: T[];
    other: T[];
};

export class TorBoxService
    implements DebridService, DebridCacheService, TorrentCacheProvider
{
    private readonly torBoxClient: HttpClient;
    private readonly apiToken: string;

    private cachedTorrents: TorBoxTorrent[] = [];
    private lastCachedAt: Date | undefined;
    private cachedTorrentsPromise: Promise<TorBoxTorrent[]> | undefined;

    constructor(
        apiToken: string,
        private readonly torrentRepository?: IndexedTorrentRepository,
    ) {
        this.apiToken = apiToken;
        this.torBoxClient = new HttpClient({
            baseURL: "https://api.torbox.app/v1/api",
            timeout: TORBOX_REQUEST_TIMEOUT,
            headers: {
                Authorization: `Bearer ${apiToken}`,
            },
        });
    }

    public getName(): string {
        return "TorBox (cache)";
    }

    public async getCachedTorrents(_mediaInfo: MediaInfo): Promise<Torrent[]> {
        const torrents: Torrent[] = (await this.fetchCachedTorrents()).map(
            (torrent) => ({
                hash: torrent.hash.toLowerCase(),
                size: torrent.size,
                seeds: 1,
                name: torrent.name,
            }),
        );
        console.debug(`Got ${torrents.length} from TorBox cache`);

        return torrents;
    }

    public async cacheTorrent(hash: string): Promise<CacheTorrentResult> {
        const normalizedHash = hash.trim().toLowerCase();
        const existingTorrent = await this.getExistingTorrent(normalizedHash);
        if (existingTorrent) {
            return this.toCacheTorrentResult(existingTorrent, true);
        }

        const torrent = await this.addNewTorrent(normalizedHash);
        return this.toCacheTorrentResult(torrent, false);
    }

    public async buildDownloadLink({
        hash,
        season,
        episode,
    }: {
        hash: string;
        season: number;
        episode: number;
    }): Promise<string> {
        const existingTorrent =
            (await this.getExistingTorrent(hash)) ||
            (await this.addNewTorrent(hash));
        return await this.generateDownloadLink({
            torrent: existingTorrent,
            season,
            episode,
        });
    }

    public async buildStreams(
        torrents: EnrichedTorrent[],
    ): Promise<StreamInfo[]> {
        const candidateBuckets = this.groupByQuality(torrents);
        this.sortCandidateBuckets(candidateBuckets);
        const streamBuckets = this.createQualityBuckets<StreamInfo>();

        for (let i = 0; i < MAX_CACHE_CHECK_BATCHES; i++) {
            if (this.isSelectionSatisfied(streamBuckets, candidateBuckets)) {
                return this.flattenQualityBuckets(streamBuckets);
            }

            const batch = this.getNextBatch(candidateBuckets, streamBuckets);
            if (batch.length == 0) {
                break;
            }

            const cachedFiles = await this.getCachedFiles(batch);
            console.debug(`Found ${cachedFiles.size} cached torrents`);
            await this.markTorrentsCached(cachedFiles);

            for (const torrent of batch) {
                const stream = await this.buildStream(
                    torrent,
                    cachedFiles.get(torrent.hash.toLowerCase()) || [],
                );

                if (stream) {
                    this.addToQualityBucket(streamBuckets, stream);
                }
            }
        }

        return this.flattenQualityBuckets(streamBuckets);
    }

    private sortCandidateBuckets(
        buckets: QualityBuckets<EnrichedTorrent>,
    ): void {
        buckets.hdr4k.sort(compareTorrent);
        buckets.sdr4k.sort(compareTorrent);
        buckets.other.sort(compareTorrent);
    }

    private getNextBatch(
        buckets: QualityBuckets<EnrichedTorrent>,
        streamBuckets: QualityBuckets<StreamInfo>,
    ): EnrichedTorrent[] {
        const missingSlots = this.getMissingStreamSlots(streamBuckets);
        const hdrCandidateLimit = this.toCandidateLimit(missingSlots.hdr4k);
        const fourKCandidateLimit = this.toCandidateLimit(
            Math.max(missingSlots.hdr4k, missingSlots.total4k),
        );
        const totalCandidateLimit = this.toCandidateLimit(
            Math.max(
                missingSlots.hdr4k,
                missingSlots.total4k,
                missingSlots.total,
            ),
        );
        const batch: EnrichedTorrent[] = [];
        batch.push(...this.takeCandidates(buckets.hdr4k, hdrCandidateLimit));
        batch.push(
            ...this.takeCandidates(
                buckets.sdr4k,
                fourKCandidateLimit - batch.length,
            ),
        );
        batch.push(
            ...this.takeCandidates(
                buckets.other,
                totalCandidateLimit - batch.length,
            ),
        );
        return batch;
    }

    private getMissingStreamSlots(streamBuckets: QualityBuckets<StreamInfo>): {
        hdr4k: number;
        total4k: number;
        total: number;
    } {
        const targetCounts = this.getTargetStreamCounts(streamBuckets);

        return {
            hdr4k: Math.max(0, MAX_4K_HDR_RESULTS - targetCounts.hdr4k),
            total4k: Math.max(0, MAX_4K_RESULTS - targetCounts.total4k),
            total: Math.max(0, MAX_STREAM_RESULTS - targetCounts.total),
        };
    }

    private toCandidateLimit(missingStreamSlots: number): number {
        return Math.min(
            CACHE_CHECK_BATCH_SIZE,
            Math.ceil(
                (missingStreamSlots * CACHE_CHECK_BATCH_SIZE) /
                    MAX_STREAM_RESULTS,
            ),
        );
    }

    private isSelectionSatisfied(
        streamBuckets: QualityBuckets<StreamInfo>,
        remainingCandidates: QualityBuckets<EnrichedTorrent>,
    ): boolean {
        const targetCounts = this.getTargetStreamCounts(streamBuckets);
        if (targetCounts.total < MAX_STREAM_RESULTS) {
            return false;
        }

        const hasMoreHdrCandidates = remainingCandidates.hdr4k.length > 0;
        if (targetCounts.hdr4k < MAX_4K_HDR_RESULTS && hasMoreHdrCandidates) {
            return false;
        }

        const hasMore4kCandidates =
            remainingCandidates.hdr4k.length +
                remainingCandidates.sdr4k.length >
            0;
        if (targetCounts.total4k < MAX_4K_RESULTS && hasMore4kCandidates) {
            return false;
        }

        return true;
    }

    private takeCandidates<T>(candidates: T[], count: number): T[] {
        return candidates.splice(0, Math.max(0, count));
    }

    private flattenQualityBuckets<T extends EnrichedTorrent>(
        buckets: QualityBuckets<T>,
    ): T[] {
        return [...buckets.hdr4k, ...buckets.sdr4k, ...buckets.other];
    }

    private getTargetStreamCounts(buckets: QualityBuckets<StreamInfo>): {
        hdr4k: number;
        total4k: number;
        total: number;
    } {
        const hdr4k = Math.min(buckets.hdr4k.length, MAX_4K_HDR_RESULTS);
        const sdr4k = Math.min(buckets.sdr4k.length, MAX_4K_RESULTS - hdr4k);
        const total4k = hdr4k + sdr4k;
        const other = Math.min(
            buckets.other.length,
            MAX_STREAM_RESULTS - total4k,
        );

        return {
            hdr4k,
            total4k,
            total: total4k + other,
        };
    }

    private groupByQuality<T extends EnrichedTorrent>(
        torrents: T[],
    ): QualityBuckets<T> {
        const buckets = this.createQualityBuckets<T>();

        for (const torrent of torrents) {
            this.addToQualityBucket(buckets, torrent);
        }

        return buckets;
    }

    private createQualityBuckets<
        T extends EnrichedTorrent,
    >(): QualityBuckets<T> {
        return {
            hdr4k: [],
            sdr4k: [],
            other: [],
        };
    }

    private addToQualityBucket<T extends EnrichedTorrent>(
        buckets: QualityBuckets<T>,
        torrent: T,
    ): void {
        if (this.is4kHdr(torrent)) {
            buckets.hdr4k.push(torrent);
        } else if (this.is4kSdr(torrent)) {
            buckets.sdr4k.push(torrent);
        } else {
            buckets.other.push(torrent);
        }
    }

    private is4kHdr(torrent: EnrichedTorrent): boolean {
        return (
            torrent.metadata.resolution >= RESOLUTION_4K &&
            (torrent.metadata.color == VideoColor.DV ||
                torrent.metadata.color == VideoColor.HDR)
        );
    }

    private is4kSdr(torrent: EnrichedTorrent): boolean {
        return (
            torrent.metadata.resolution >= RESOLUTION_4K &&
            torrent.metadata.color == VideoColor.SDR
        );
    }

    private async fetchCachedTorrents(): Promise<TorBoxTorrent[]> {
        if (
            !this.lastCachedAt ||
            this.lastCachedAt <
                new Date(new Date().getTime() - MY_TORRENTS_CACHE_DURATION)
        ) {
            if (!this.cachedTorrentsPromise) {
                console.debug("Cached is expired or empty, fetch my torrents.");
                this.cachedTorrentsPromise = this.getMyTorrents();
            }

            try {
                this.cachedTorrents = await this.cachedTorrentsPromise;
                this.lastCachedAt = new Date();
            } finally {
                this.cachedTorrentsPromise = undefined;
            }
        }

        return this.cachedTorrents;
    }

    private async getMyTorrents(): Promise<TorBoxTorrent[]> {
        const torrents: TorBoxTorrent[] = [];
        const limit = 200;
        let offset = 0;
        while (true) {
            const response = await this.torBoxClient.get("/torrents/mylist", {
                params: {
                    limit,
                    bypass_cache: true,
                    offset,
                },
            });
            const data = (await response.json()) as TorBoxAPIResponse<
                TorBoxTorrent[]
            >;

            if (!data.success) {
                console.info("Unable to fetch torrents:", data);
                throw new Error("Unexpected response from TorBox");
            }

            for (const torrent of data.data) {
                if (torrent.download_finished && !torrent.download_present) {
                    console.info(
                        `Got invalid torrent ${torrent.hash}, deleting it.`,
                    );
                    this.deleteTorrent(torrent);
                } else {
                    torrents.push(torrent);
                }
            }

            if (data.data.length < limit) {
                break;
            }
            offset += limit;
        }

        return torrents;
    }

    private async getExistingTorrent(
        hash: string,
    ): Promise<TorBoxTorrent | undefined> {
        const torrents = await this.fetchCachedTorrents();

        for (const torrent of torrents) {
            if (torrent.hash.toLowerCase() == hash) {
                if (!torrent.download_finished) {
                    console.debug(
                        `Found torrent which is downloading, so try to get a fresh update.`,
                    );
                    const refreshedTorrent = await this.getTorrentInfo(
                        torrent.id,
                    );
                    if (refreshedTorrent.download_finished) {
                        this.invalidateCachedTorrents();
                    }
                    return refreshedTorrent;
                }

                return torrent;
            }
        }

        return undefined;
    }

    private toCacheTorrentResult(
        torrent: TorBoxTorrent,
        alreadyAdded: boolean,
    ): CacheTorrentResult {
        return {
            hash: torrent.hash.toLowerCase(),
            torrentId: torrent.id,
            name: torrent.name,
            size: torrent.size,
            downloadState: torrent.download_state,
            downloadFinished: torrent.download_finished,
            downloadPresent: torrent.download_present,
            alreadyAdded,
        };
    }

    private invalidateCachedTorrents() {
        console.debug(`Invalid cache of torrents.`);
        this.lastCachedAt = undefined;
    }

    private async deleteTorrent(torrent: TorBoxTorrent): Promise<void> {
        try {
            console.debug(
                `Delete ${torrent.id}, ${torrent.hash} because it's inactive`,
            );
            const response = await this.torBoxClient.post(
                "/torrents/controltorrent",
                {
                    body: {
                        torrent_id: torrent.id,
                        operation: "delete",
                    },
                },
            );
            const data = (await response.json()) as TorBoxAPIResponse<unknown>;

            if (!data.success) {
                console.info(`Unable to delete torrent ${torrent.id}:`, data);
            }
        } catch (err) {
            console.info(
                `Unable to delete file ${torrent.id}, ${torrent.hash}`,
                err,
            );
        }
    }

    private async addNewTorrent(hash: string): Promise<TorBoxTorrent> {
        this.invalidateCachedTorrents();
        const response = await this.torBoxClient.postForm(
            "/torrents/createtorrent",
            {
                magnet: `magnet:?xt=urn:btih:${hash}`,
                allow_zip: "false",
                seed: "3",
            },
        );
        const data =
            (await response.json()) as TorBoxAPIResponse<TorBoxCreateTorrentResponse>;

        if (!data.success) {
            console.info(`Failed to add torrent ${hash}:`, data);
            throw new Error("Failed to add torrent");
        }

        return await this.getTorrentInfo(data.data.torrent_id);
    }

    private async getTorrentInfo(torrentId: number): Promise<TorBoxTorrent> {
        const response = await this.torBoxClient.get("/torrents/mylist", {
            params: {
                bypass_cache: true,
                id: torrentId,
            },
        });
        const data =
            (await response.json()) as TorBoxAPIResponse<TorBoxTorrent>;

        if (!data.success) {
            console.info(`Failed to fetch torrent for ${torrentId}`, data);
            throw new Error("Failed to fetch torrent info");
        }

        return data.data;
    }

    private async generateDownloadLink({
        torrent,
        season,
        episode,
    }: {
        torrent: TorBoxTorrent;
        season: number;
        episode: number;
    }): Promise<string> {
        if (!torrent.download_finished) {
            console.debug(
                `Torrent ${torrent.hash} is still in ${torrent.download_state}`,
            );
            throw new TorrentDownloadingError();
        }

        if (!torrent.download_present) {
            console.info(
                `Torrent ${torrent.hash} is not available for downloading`,
            );
            await this.deleteTorrent(torrent);
            this.invalidateCachedTorrents();
            throw new Error("Torrent isn't ready for downloading");
        }

        const cachedFile = this.findCachedMediaFile({
            cachedFiles: torrent.files,
            season,
            episode,
        });
        if (!cachedFile) {
            console.info(`Torrent ${torrent.hash} has no file for downloading`);
            throw new Error("Torrent has no file for streaming");
        }

        const response = await this.torBoxClient.get("/torrents/requestdl", {
            params: {
                zip_link: false,
                torrent_file: false,
                torrent_id: torrent.id,
                file_id: cachedFile.id,
                token: this.apiToken,
            },
        });
        const data = (await response.json()) as TorBoxAPIResponse<string>;

        if (!data.success) {
            console.info(
                `Unable to generate download link for ${torrent.hash}, ${torrent.id}, ${cachedFile.id}.`,
            );
            throw new Error("Unable to generate download link.");
        }

        return data.data;
    }

    private async getCachedFiles(
        torrents: EnrichedTorrent[],
    ): Promise<Map<string, CachedFile[]>> {
        const hashes = torrents.map((torrent) => torrent.hash);
        console.debug(`Fetching cached files for ${hashes}`);
        try {
            return await this.checkCachedFiles(hashes);
        } catch (error) {
            console.warn("failure when checking cached files", error);
            return new Map<string, CachedFile[]>();
        }
    }

    private async markTorrentsCached(
        cachedFiles: Map<string, CachedFile[]>,
    ): Promise<void> {
        if (!this.torrentRepository) {
            return;
        }

        const hashes = [...cachedFiles.entries()]
            .filter(([, files]) => files.length > 0)
            .map(([hash]) => hash);

        try {
            await this.torrentRepository.markLastCachedAt(hashes, new Date());
        } catch (error) {
            console.warn(
                "Failed to update last cached time for TorBox torrents",
                error,
            );
        }
    }

    private async checkCachedFiles(
        hashes: string[],
    ): Promise<Map<string, CachedFile[]>> {
        const response = await this.torBoxClient.get("/torrents/checkcached", {
            params: {
                format: "list",
                list_files: true,
                hash: hashes,
            },
        });
        const data = (await response.json()) as TorBoxAPIResponse<
            TorBoxCheckCachedItem[]
        >;

        const cachedFiles = new Map<string, CachedFile[]>();
        for (const item of data.data) {
            cachedFiles.set(item.hash.toLowerCase(), item.files);
        }

        return cachedFiles;
    }

    private async buildStream(
        torrent: EnrichedTorrent,
        cachedFiles: CachedFile[],
    ): Promise<StreamInfo | undefined> {
        if (cachedFiles.length == 0) {
            return undefined;
        }

        const { season, episode } = torrent.mediaInfo;
        const cachedFile = this.findCachedMediaFile({
            cachedFiles,
            season,
            episode,
        });
        if (!cachedFile) {
            console.debug(
                `Couldn't find the cached media file for ${torrent.hash}, ${torrent.name}`,
            );
            return undefined;
        }

        if (
            cachedFile.size < FILE_SIZE_MIN ||
            cachedFile.size > FILE_SIZE_MAX
        ) {
            console.debug(
                `Excluded ${torrent.hash}, ${torrent.name} due to size of the cached file ${cachedFile.size}.`,
            );
            return undefined;
        }

        const oldMetadata = torrent.metadata;
        const metadata = parseMetadata(cachedFile.name);
        return {
            ...torrent,
            metadata: {
                ...oldMetadata,
                color: Math.max(metadata.color, oldMetadata.color),
                source: Math.max(metadata.source, oldMetadata.source),
                videoCodec: Math.max(
                    metadata.videoCodec,
                    oldMetadata.videoCodec,
                ),
                resolution: Math.max(
                    metadata.resolution,
                    oldMetadata.resolution,
                ),
            },
            cachedFile: cachedFile,
            isDownloaded: await this.isDownloaded(torrent.hash),
        };
    }

    private async isDownloaded(hash: string): Promise<boolean> {
        const torrents = await this.fetchCachedTorrents();
        for (const torrent of torrents) {
            if (torrent.hash == hash) {
                console.debug(`${hash} is downloaded`);
                return true;
            }
        }

        console.debug(`${hash} is not downloaded`);
        return false;
    }

    private findCachedMediaFile({
        cachedFiles,
        season,
        episode,
    }: {
        cachedFiles: CachedFile[];
        season: number;
        episode: number;
    }): CachedFile | undefined {
        if (season == 0 && episode == 0) {
            return this.findTheLargestMediaFile(cachedFiles);
        } else {
            return this.findTheBestEpisodeFile({
                cachedFiles,
                season,
                episode,
            });
        }
    }

    private findTheLargestMediaFile(
        cachedFiles: CachedFile[],
    ): CachedFile | undefined {
        let bestFile: CachedFile | undefined = undefined;
        for (const cachedFile of cachedFiles) {
            if (!this.isMediaFile(cachedFile.name)) {
                continue;
            }

            if (!bestFile || bestFile.size < cachedFile.size) {
                bestFile = cachedFile;
            }
        }

        return bestFile;
    }

    private isMediaFile(filename: string): boolean {
        return MEDIA_CONTAINERS.some((extension) =>
            filename.toLowerCase().endsWith(extension),
        );
    }

    private findTheBestEpisodeFile({
        cachedFiles,
        season,
        episode,
    }: {
        cachedFiles: CachedFile[];
        episode: number;
        season: number;
    }): CachedFile | undefined {
        const mediaFiles = cachedFiles.filter((f) => this.isMediaFile(f.name));

        // Tier 1: files carrying a recognisable season+episode (or bare episode
        // with an explicit "E" prefix). This is an exact match on the episode
        // number, so it can never confuse E02 with E20 or a stray year digit.
        let bestFile: CachedFile | undefined = undefined;
        let anyFileHadEpisodeTag = false;
        for (const cachedFile of mediaFiles) {
            const match = this.getEpisodeMatch(cachedFile.name);
            if (!match) {
                continue;
            }
            anyFileHadEpisodeTag = true;
            if (
                match.season == season &&
                match.episode == episode &&
                (!bestFile || bestFile.size < cachedFile.size)
            ) {
                bestFile = cachedFile;
            }
        }

        if (bestFile) {
            console.debug(
                `[EpisodeSelect] Selected S${season}E${episode} via episode tag: "${bestFile.name}"`,
            );
            return bestFile;
        }

        // If at least one file had a clear episode tag but none matched the
        // requested episode, the pack simply does not contain it. Falling back
        // to fuzzy matching here would pick an unrelated file, so stop.
        if (anyFileHadEpisodeTag) {
            console.debug(
                `[EpisodeSelect] No file matched S${season}E${episode} (files were tagged, requested episode absent)`,
            );
            return undefined;
        }

        // Tier 2: fuzzy fallback for files with no recognisable episode tag,
        // ordered strictly from most specific to least specific so a precise
        // match always wins before a loose one is even attempted.
        const longEpisode = String(episode).padStart(2, "0");
        const longSeason = String(season).padStart(2, "0");
        const fuzzyRegexes = [
            // Compact combined form, e.g. "102" or "0102" for S01E02.
            `\\b(${season}|${longSeason})${longEpisode}\\b`,
            // Season number then episode number, both on word boundaries.
            `\\b(${season}|${longSeason})\\b.*\\b(${longEpisode}|${episode})\\b`,
            // Episode number alone on a word boundary (loosest, last resort).
            `\\b(${longEpisode}|${episode})\\b`,
        ].map((str) => new RegExp(str, "i"));

        for (let i = 0; i < fuzzyRegexes.length; i++) {
            const match = this.findBestMatchedEpisode(
                mediaFiles,
                fuzzyRegexes[i],
            );
            if (match) {
                console.debug(
                    `[EpisodeSelect] Selected S${season}E${episode} via fuzzy regex #${i} (${fuzzyRegexes[i]}): "${match.name}"`,
                );
                return match;
            }
        }

        console.debug(
            `[EpisodeSelect] No file matched for S${season}E${episode}`,
        );
        return undefined;
    }

    private findBestMatchedEpisode(
        cachedFiles: CachedFile[],
        regex: RegExp,
    ): CachedFile | undefined {
        let bestFile: CachedFile | undefined = undefined;
        for (const cachedFile of cachedFiles) {
            if (
                cachedFile.name.match(regex) &&
                (!bestFile || bestFile.size < cachedFile.size)
            ) {
                bestFile = cachedFile;
            }
        }
        return bestFile;
    }

    /**
     * Extracts season and episode from a file name (which may include a parent
     * folder). Recognises full "SxxExx" style tags as well as a bare episode
     * tag ("Exx"), in which case the season is taken from any "Sxx" elsewhere in
     * the path, defaulting to season 1.
     */
    private getEpisodeMatch(filename: string): EpisodeMatch | undefined {
        for (const regex of SEASON_EPISODE_PATTERNS) {
            const matches = filename.match(regex);
            if (matches) {
                return {
                    season: parseInt(matches[1], 10),
                    episode: parseInt(matches[2], 10),
                };
            }
        }

        const episodeOnly = filename.match(EPISODE_ONLY_PATTERN);
        if (episodeOnly) {
            const seasonMatch = filename.match(SEASON_ONLY_PATTERN);
            return {
                season: seasonMatch ? parseInt(seasonMatch[1], 10) : 1,
                episode: parseInt(episodeOnly[1], 10),
            };
        }

        return undefined;
    }
}
