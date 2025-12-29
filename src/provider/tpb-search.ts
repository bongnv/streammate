import axios from "axios";

import { ContentType, MediaMetaInfo } from "../model/media-info";
import { Torrent } from "../model/enriched-torrent";
import { TorrentSearchProvider } from "./types";
import { REQUEST_TIMEOUT } from "../common/constants";
import { safeParseInt } from "../common/utils";
import { keywordByNameAndYear, KeyworkStrategy } from "./keyword-generator";

const TV_CATEGORIES = [200, 205, 208, 212, 299];
const MOVIE_CATEGORIES = [200, 201, 203, 207, 211, 299];

export class TPBSearch implements TorrentSearchProvider {
    private readonly tpbClient = axios.create({
        baseURL: "https://apibay.org",
        timeout: REQUEST_TIMEOUT,
    });

    private readonly keywordGenerator: KeyworkStrategy;

    constructor(keywordGenerator: KeyworkStrategy = keywordByNameAndYear) {
        this.keywordGenerator = keywordGenerator;
    }

    public getName(): string {
        return `TPBSearch (${this.keywordGenerator.name})`;
    }

    public async searchTorrents(
        mediaMetaInfo: MediaMetaInfo,
    ): Promise<Torrent[]> {
        if (
            !this.keywordGenerator.isSupported(
                mediaMetaInfo.mediaInfo.contentType,
            )
        ) {
            console.debug(
                `Skipped TPBSearch because ${mediaMetaInfo.mediaInfo.contentType}, ${this.keywordGenerator.name} is not supported`,
            );
            return [];
        }

        const categories =
            mediaMetaInfo.mediaInfo.contentType == ContentType.MOVIE
                ? MOVIE_CATEGORIES
                : TV_CATEGORIES;
        const response = await this.tpbClient.get(
            `/q.php?q=${this.keywordGenerator.generate(mediaMetaInfo)}&cat=${categories}&orderBy=seeds&sortBy=desc`,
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
        console.debug(
            `Found ${torrents.length} from TPBSearch, ${this.keywordGenerator.name}`,
        );
        return torrents;
    }
}
