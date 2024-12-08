import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { MediaInfo, MediaMetaInfo } from "../model/media-info";

export interface TorrentProvider {
    fetchTorrents(mediaInfo: MediaInfo): Promise<EnrichedTorrent[]>;
}

export interface TorrentSearchProvider {
    searchTorrents(mediaMetaInfo: MediaMetaInfo): Promise<Torrent[]>;
}
