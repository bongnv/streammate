import { HttpClient } from "../common/http-client";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { parseMetadata } from "../service/torrent-parser";
import { REQUEST_TIMEOUT } from "../common/constants";
import { MovieTorrentProvider, CompleteSeriesTorrentProvider } from "./types";

interface TorBoxSearchTorrent {
    hash: string;
    last_known_seeders: number;
    raw_title: string;
    size: number;
}

interface TorBoxSearchResponse {
    data?: {
        torrents?: TorBoxSearchTorrent[];
    };
}

export class TorBoxProvider
    implements MovieTorrentProvider, CompleteSeriesTorrentProvider
{
    private readonly torBoxClient: HttpClient;

    constructor(apiToken: string) {
        this.torBoxClient = new HttpClient({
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
        console.debug(`Loaded ${torrents.length} complete series from TorBox`);
        return torrents;
    }

    private async fetchAllTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.torBoxClient.get(
            `/torrents/imdb:${mediaInfo.imdbCode}`,
        );

        const data = (await response.json()) as TorBoxSearchResponse;

        return (data?.data?.torrents || []).map((torrent) => ({
            hash: torrent.hash.toLowerCase(),
            seeds: torrent.last_known_seeders,
            name: torrent.raw_title,
            size: torrent.size,
            metadata: parseMetadata(torrent.raw_title),
            mediaInfo,
        }));
    }
}
