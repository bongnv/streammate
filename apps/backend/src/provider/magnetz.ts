import { HttpClient } from "../common/http-client";
import { REQUEST_TIMEOUT } from "../common/constants";
import { Torrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentSearchProvider } from "./types";

interface MagnetzTorrent {
    info_hash: string;
    name: string;
    size: number;
    seeders: number;
}

interface MagnetzResponse {
    data?: MagnetzTorrent[];
}

export class MagnetzSearchProvider implements TorrentSearchProvider {
    private readonly magnetzClient = new HttpClient({
        baseURL: "https://magnetz.eu",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "Magnetz";
    }

    public async searchTorrents(
        keyword: string,
        _mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const response = await this.magnetzClient.get(
            `/api/magnets/search?query=${encodeURIComponent(keyword)}`,
        );
        const data = (await response.json()) as MagnetzResponse;

        const torrents: Torrent[] = (data?.data || []).map((item) => ({
            hash: item.info_hash.toLowerCase(),
            name: item.name,
            size: item.size,
            seeds: item.seeders,
        }));

        console.debug(`Got ${torrents.length} from Magnetz`);
        return torrents;
    }
}
