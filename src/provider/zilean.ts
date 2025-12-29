import axios, { AxiosInstance } from "axios";
import { TorrentProvider } from "./types";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { parseMetadata } from "../service/torrent-parser";
import { REQUEST_TIMEOUT } from "../common/constants";

export class ZileanProvider implements TorrentProvider {
    private readonly zileanClient: AxiosInstance;

    constructor() {
        this.zileanClient = axios.create({
            baseURL: "https://zilean.elfhosted.com",
            timeout: REQUEST_TIMEOUT,
        });
    }

    public getName(): string {
        return "Zilean";
    }

    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.zileanClient.get(
            `/dmm/filtered?imdbId=${mediaInfo.imdbCode}`,
        );

        const torrents = (response.data || []).map(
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
        console.debug(`Loaded ${torrents.length} from Zilean`);
        return torrents;
    }
}
