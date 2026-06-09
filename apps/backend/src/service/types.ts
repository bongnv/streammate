import { EnrichedTorrent } from "../model/enriched-torrent";
import { StreamInfo } from "../model/stream";
import { MediaInfo } from "../model/media-info";

/**
 * Strategy interface for torrent search.
 * Each strategy encapsulates the complete search logic for a specific search type,
 * including caching, freshness checks, background indexing, and fetching from providers.
 */
export interface TorrentSearchStrategy {
    /**
     * Search for torrents with full caching and indexing support.
     * This is the main entry point that handles:
     * - Checking if cached data is fresh
     * - Fetching from providers if needed
     * - Background indexing for stale data
     * Returns both the candidates and whether the data is fresh.
     */
    searchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }>;

    /**
     * Get the name of this strategy for logging/debugging.
     */
    getName(): string;
}

export type StreamBehaviorHints = {
    filename: string;
    bingeGroup: string;
    videoSize: number;
};

export type StreamItem = {
    url: string;
    name: string;
    title: string;
    behaviorHints?: StreamBehaviorHints;
};

export type GetStreamsResponse = {
    streams: StreamItem[];
    shouldCache: boolean;
};

export interface DebridService {
    buildStreams(torrents: EnrichedTorrent[]): Promise<StreamInfo[]>;
    buildDownloadLink(params: {
        hash: string;
        season: number;
        episode: number;
    }): Promise<string>;
}

export type CacheTorrentResult = {
    hash: string;
    torrentId: number;
    name: string;
    size: number;
    downloadState: string;
    downloadFinished: boolean;
    downloadPresent: boolean;
    alreadyAdded: boolean;
};

export interface DebridCacheService {
    cacheTorrent(hash: string): Promise<CacheTorrentResult>;
}
