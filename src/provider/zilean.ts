import { HttpClient } from "../common/http-client";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { parseMetadata } from "../service/torrent-parser";
import { REQUEST_TIMEOUT } from "../common/constants";
import { SearchType } from "../common/types";
import { TorrentProvider } from "./types";

interface ZileanTorrent {
    info_hash: string;
    raw_title: string;
    size: number;
}

export class ZileanProvider implements TorrentProvider {
    private readonly zileanClient: HttpClient;

    constructor() {
        this.zileanClient = new HttpClient({
            baseURL: "https://zilean.elfhosted.com",
            timeout: REQUEST_TIMEOUT,
        });
    }

    public getName(): string {
        return "Zilean";
    }

    public async fetchTorrents(
        searchType: SearchType,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        // Zilean supports both movies and complete series
        if (
            searchType !== SearchType.MOVIE &&
            searchType !== SearchType.COMPLETE_SERIES
        ) {
            return [];
        }

        const torrents = await this.fetchAllTorrents(mediaInfo);
        const typeName =
            searchType === SearchType.MOVIE ? "movies" : "torrents";
        console.debug(`Loaded ${torrents.length} ${typeName} from Zilean`);
        return torrents;
    }

    private async fetchAllTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.zileanClient.get(
            `/dmm/filtered?imdbId=${mediaInfo.imdbCode}`,
        );

        const data = (await response.json()) as ZileanTorrent[];

        return (data || []).map(
            ({
                info_hash: hash,
                raw_title: name,
                size,
            }: {
                info_hash: string;
                raw_title: string;
                size: number;
            }) => ({
                hash: hash.toLowerCase(),
                seeds: 1,
                name,
                size,
                metadata: parseMetadata(name),
                mediaInfo,
            }),
        );
    }
}
