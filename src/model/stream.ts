import { EnrichedTorrent } from "./enriched-torrent";

export type CachedFile = {
    name: string;
    size: number;
};

export type StreamInfo = EnrichedTorrent & {
    cachedFile?: CachedFile;
};
