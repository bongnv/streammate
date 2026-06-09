import { MediaInfo } from "./media-info";

export enum VideoCodec {
    UNKNOWN,
    XVID,
    X264,
    X265,
}

export enum VideoColor {
    SDR,
    HDR,
    DV,
}

export enum TorrentSource {
    UNKNOWN,
    CAM,
    TS,
    SCR,
    HDTV,
    DVD,
    WEB,
    BLURAY,
}

export type Torrent = {
    hash: string;
    name: string;
    size: number;
    seeds: number;
};

export type Metadata = {
    title: string;
    resolution: number;
    fromYear: number;
    toYear: number;
    videoCodec: VideoCodec;
    is3D: boolean;
    isRemux: boolean;
    fromSeason: number;
    toSeason: number;
    fromEpisode: number;
    toEpisode: number;
    color: VideoColor;
    languages: Set<string>;
    source: TorrentSource;
};

export type EnrichedTorrent = Torrent & {
    metadata: Metadata;
    mediaInfo: MediaInfo;
    lastCachedAt?: Date;
};
