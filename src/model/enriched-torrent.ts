import { MediaInfo } from "./media-info";

export type Torrent = {
    hash: string;
    name: string;
    size: number;
    seeds: number;
};

export type Metadata = {
    title: string;
};

export type EnrichedTorrent = {
    torrent: Torrent;
    metadata: Metadata;
    mediaInfo: MediaInfo;
};
