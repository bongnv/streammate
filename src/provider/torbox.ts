import axios, { AxiosInstance } from "axios";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentProvider } from "./types";
import { parseMetadata } from "../service/torrent-parser";

export class TorBoxProvider implements TorrentProvider {
    private readonly torBoxClient: AxiosInstance;

    constructor(apiToken: string) {
        this.torBoxClient = axios.create({
            baseURL: "https://search-api.torbox.app",
            timeout: 5000,
            headers: {
                Authorization: `Bearer ${apiToken}`,
            },
        });
    }
    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.torBoxClient.get(
            `/torrents/imdb:${mediaInfo.imdbCode}`,
        );

        if (response.status != 200 || !response.data.success) {
            console.warn(
                `Failed to fetch response from TorBox Search ${response.data}`,
            );
        }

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
        console.debug(`Loaded ${torrents.length} from TorBox`);
        return torrents;
    }
}
