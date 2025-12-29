import axios, { AxiosInstance } from "axios";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import {
    MovieTorrentProvider,
    CompleteSeriesTorrentProvider,
} from "./types";
import { parseMetadata } from "../service/torrent-parser";
import { REQUEST_TIMEOUT } from "../common/constants";

export class TorBoxProvider
    implements MovieTorrentProvider, CompleteSeriesTorrentProvider
{
    private readonly torBoxClient: AxiosInstance;

    constructor(apiToken: string) {
        this.torBoxClient = axios.create({
            baseURL: "https://search-api.torbox.app",
            timeout: REQUEST_TIMEOUT,
            headers: {
                Authorization: `Bearer ${apiToken}`,
            },
        });
    }

    public getName(): string {
        return "TorBox";
    }

    private async fetchAllTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.torBoxClient.get(
            `/torrents/imdb:${mediaInfo.imdbCode}`,
        );

        const torrents = (response.data?.data.torrents || []).map(
            ({
                hash,
                last_known_seeders: seeds,
                raw_title: name,
                size,
            }: {
                hash: string;
                last_known_seeders: number;
                raw_title: string;
                size: number;
            }) => ({
                hash: hash.toLowerCase(),
                seeds,
                name,
                size,
                metadata: parseMetadata(name),
                mediaInfo,
            }),
        );
        return torrents;
    }

    public async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo);
        console.debug(`Loaded ${torrents.length} movies from TorBox`);
        return torrents;
    }

    public async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo);
        console.debug(`Loaded ${torrents.length} torrents from TorBox`);
        return torrents;
    }

}
