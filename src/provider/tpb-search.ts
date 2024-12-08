import axios from "axios";

import { ContentType, MediaMetaInfo } from "../model/media-info";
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

    private readonly generateKeyword: (mediaMetaInfo: MediaMetaInfo) => string;
    private readonly isSeriesOnly: boolean = false;

    constructor(
        keywordFn: (mediaMetaInfo: MediaMetaInfo) => string,
        isSeriesOnly: boolean = false,
    ) {
        this.generateKeyword = keywordFn;
        this.isSeriesOnly = isSeriesOnly;
    }

    public async searchTorrents(
        mediaMetaInfo: MediaMetaInfo,
    ): Promise<Torrent[]> {
        if (
            this.isSeriesOnly &&
            mediaMetaInfo.mediaInfo.contentType != ContentType.SERIES
        ) {
            return [];
        }

        const categories =
            mediaMetaInfo.mediaInfo.contentType == ContentType.MOVIE
                ? MOVIE_CATEGORIES
                : TV_CATEGORIES;
        const response = await this.tpbClient.get(
            `/q.php?q=${this.generateKeyword(mediaMetaInfo)}&cat=${categories}&orderBy=seeds&sortBy=desc`,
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
