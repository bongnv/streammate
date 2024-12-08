import { TorrentSource } from "../model/enriched-torrent";

export const RESOLUTION_4K = 2160;
export const FILE_SIZE_MAX: number = 20 * (1 << 30);
export const FILE_SIZE_MIN: number = 100 * (1 << 20);
export const EXCLUDED_SOURCES: Set<TorrentSource> = new Set([
    TorrentSource.SCR,
    TorrentSource.CAM,
    TorrentSource.TS,
]);
export const MAX_4K_HDR_RESULTS: number = 20;
export const MAX_4K_RESULTS: number = MAX_4K_HDR_RESULTS + 10;
export const MAX_RESULTS: number = MAX_4K_RESULTS + 10;
export const CACHE_CHECK_BATCH_SIZE: number = 10;
export const TORRENT_FRESH_DURATION = 3 * 30 * 24 * 60 * 60 * 1000; // 3 months
export const INDEX_FRESH_DURATION = 4 * 60 * 60 * 1000; // 4 hours
export const REQUEST_TIMEOUT = 8000; // 8s

const STATIC_HOST = "https://torrentio.strem.fun/videos/";
export const DOWNLOADING_ERROR_URL = STATIC_HOST + "downloading_v2.mp4";
export const SYSTEM_ERROR_URL = STATIC_HOST + "failed_unexpected_v2.mp4";
