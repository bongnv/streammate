import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { MediaInfo, MediaMetaInfo } from "../model/media-info";

/**
 * Base interface for all torrent providers
 */
export interface BaseTorrentProvider {
    getName(): string;
}

/**
 * Provider that fetches movie torrents
 */
export interface MovieTorrentProvider extends BaseTorrentProvider {
    fetchMovieTorrents(mediaInfo: MediaInfo): Promise<EnrichedTorrent[]>;
}

/**
 * Provider that fetches complete series torrents (all seasons)
 */
export interface CompleteSeriesTorrentProvider extends BaseTorrentProvider {
    fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]>;
}

/**
 * Provider that fetches season pack torrents
 */
export interface SeasonPackTorrentProvider extends BaseTorrentProvider {
    fetchSeasonPackTorrents(mediaInfo: MediaInfo): Promise<EnrichedTorrent[]>;
}

/**
 * Provider that fetches individual episode torrents
 */
export interface EpisodeTorrentProvider extends BaseTorrentProvider {
    fetchEpisodeTorrents(mediaInfo: MediaInfo): Promise<EnrichedTorrent[]>;
}

/**
 * Union type for all torrent provider types
 */
export type TorrentProvider =
    | MovieTorrentProvider
    | CompleteSeriesTorrentProvider
    | SeasonPackTorrentProvider
    | EpisodeTorrentProvider;

export interface TorrentSearchProvider {
    getName(): string;
    searchTorrents(mediaMetaInfo: MediaMetaInfo): Promise<Torrent[]>;
}
