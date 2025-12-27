import { EnrichedTorrent } from "../model/enriched-torrent";
import { StreamInfo } from "../model/stream";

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
