import axios from "axios";

import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { TorrentProvider } from "./types";
import { REQUEST_TIMEOUT } from "../common/constants";
import { safeParseInt } from "../common/utils";
import { parseMetadata } from "../service/torrent-parser";

export class TPBProvider implements TorrentProvider {
    private readonly tpbClient = axios.create({
        baseURL: "https://apibay.org",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "TPB";
    }

    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.tpbClient.get(
            `/q.php?q=${mediaInfo.imdbCode}&orderBy=seeds&sortBy=desc`,
        );
        const torrents: EnrichedTorrent[] = (response.data || []).map(
            ({
                info_hash: hash,
                name,
                seeders,
                size,
            }: {
                info_hash: string;
                name: string;
                seeders: string;
                size: string;
            }) => ({
                hash: hash.toLowerCase(),
                name,
                seeds: safeParseInt(seeders),
                size: safeParseInt(size),
                mediaInfo: mediaInfo,
                metadata: parseMetadata(name),
            }),
        );
        console.debug(`Found ${torrents.length} from TPB`);
        return torrents;
    }
}
