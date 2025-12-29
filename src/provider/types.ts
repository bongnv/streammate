import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { MediaInfo, MediaMetaInfo } from "../model/media-info";

export interface TorrentProvider {
    getName(): string;
    fetchTorrents(mediaInfo: MediaInfo): Promise<EnrichedTorrent[]>;
}

export interface TorrentSearchProvider {
    getName(): string;
    searchTorrents(mediaMetaInfo: MediaMetaInfo): Promise<Torrent[]>;
}
