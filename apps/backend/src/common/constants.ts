import { TorrentSource } from "../model/enriched-torrent";

export const RESOLUTION_4K = 2160;
export const TORRENT_SIZE_MAX: number = 200 * (1 << 30); // 200GB
export const FILE_SIZE_MAX: number = 20 * (1 << 30);
export const FILE_SIZE_MIN: number = 100 * (1 << 20);
export const SEEDS_MIN: number = 1;
export const SEEDS_MAX: number = 999;
export const EXCLUDED_SOURCES: Set<TorrentSource> = new Set([
    TorrentSource.SCR,
    TorrentSource.CAM,
    TorrentSource.TS,
]);
export const MAX_4K_HDR_RESULTS: number = 10;
export const MAX_4K_RESULTS: number = MAX_4K_HDR_RESULTS + 5;
export const MAX_STREAM_RESULTS: number = MAX_4K_RESULTS + 5;
export const CACHE_CHECK_BATCH_SIZE: number = 40;
export const MAX_CACHE_CHECK_BATCHES: number = 3;
export const ARCHIVED_IMDB_ID = 0;
export const TORRENT_FRESH_DURATION = 3 * 30 * 24 * 60 * 60 * 1000; // 3 months
export const MY_TORRENTS_CACHE_DURATION = 24 * 60 * 60 * 1000; // 1 day
export const EPISODE_INDEX_FRESH_DURATION = 4 * 60 * 60 * 1000; // 4 hours
export const DEFAULT_INDEX_FRESH_DURATION = 24 * 60 * 60 * 1000; // 24 hours
export const REQUEST_TIMEOUT = 8000; // 8s
export const SCRAPPING_ANT_REQUEST_TIMEOUT = 10000; // 10s
export const SCRAPINGANT_SCRAPE_TIMEOUT_SECONDS = 9;
export const TORBOX_REQUEST_TIMEOUT = 10000; // 10s

const STATIC_HOST = "https://torrentio.strem.fun/videos/";
export const DOWNLOADING_ERROR_URL = STATIC_HOST + "downloading_v2.mp4";
export const SYSTEM_ERROR_URL = STATIC_HOST + "failed_unexpected_v2.mp4";
export const STREAMS_CACHE_DURATION = 4 * 60 * 60; // 4 hours
export const STREAMS_CACHE_STALE_DURATION = 7 * 24 * 60 * 60; // 1 week
export const DOWNLOAD_LINK_CACHE_DURATION = 24 * 60 * 60; // 1 day
export const STREAMS_CACHE_CONTROL = `public, max-age=${STREAMS_CACHE_DURATION}, stale-if-error=${STREAMS_CACHE_STALE_DURATION}`;
export const DOWNLOAD_LINK_CACHE_CONTROL = `public, max-age=${DOWNLOAD_LINK_CACHE_DURATION}`;
export const CLIENT_USER_AGENT =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
export const TITLE_MAX_LENGTH = 150;
export const TITLE_FIRST_LENGTH = 50;
export const TITLE_LAST_LENGTH = TITLE_MAX_LENGTH - TITLE_FIRST_LENGTH - 3;
