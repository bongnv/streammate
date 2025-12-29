import axios from "axios";

import { ContentType, MediaInfo } from "../model/media-info";
import { Torrent } from "../model/enriched-torrent";
import { TorrentSearchProvider } from "./types";
import { REQUEST_TIMEOUT } from "../common/constants";
import { safeParseInt } from "../common/utils";

const TV_CATEGORIES = [200, 205, 208, 212, 299];
const MOVIE_CATEGORIES = [200, 201, 203, 207, 211, 299];

export class TPBSearch implements TorrentSearchProvider {
    private readonly tpbClient = axios.create({
        baseURL: "https://apibay.org",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "TPBSearch";
    }

    public async searchTorrents(
        keyword: string,
        mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const categories =
            mediaInfo.contentType === ContentType.MOVIE
                ? MOVIE_CATEGORIES
                : TV_CATEGORIES;
        const response = await this.tpbClient.get(
            `/q.php?q=${keyword}&cat=${categories}&orderBy=seeds&sortBy=desc`,
        );
        const torrents: Torrent[] = (response.data || []).map(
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
            }),
        );
        console.debug(`Found ${torrents.length} from TPBSearch`);
        return torrents;
    }
}
