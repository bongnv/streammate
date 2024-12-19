import { EnrichedTorrent } from "./enriched-torrent";

export type CachedFile = {
    id: number;
    name: string;
    size: number;
};

export type StreamInfo = EnrichedTorrent & {
    cachedFile?: CachedFile;
    isDownloaded: boolean;
};
