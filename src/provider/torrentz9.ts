import axios from "axios";

import { CLIENT_USER_AGENT, REQUEST_TIMEOUT } from "../common/constants";
import { Torrent } from "../model/enriched-torrent";
import { MediaMetaInfo } from "../model/media-info";
import { keywordByNameAndYear, KeyworkStrategy } from "./keyword-generator";
import { TorrentSearchProvider } from "./types";
import { scrapeTorrents } from "./scrape-helper";

export class TorrentZ9SearchProvider implements TorrentSearchProvider {
    private readonly keywordGenerator: KeyworkStrategy;
    private readonly torrentZ9Client = axios.create({
        baseURL: "https://torrentz9.org",
        timeout: REQUEST_TIMEOUT,
        headers: {
            "User-Agent": CLIENT_USER_AGENT,
        },
    });

    constructor(keywordGenerator: KeyworkStrategy = keywordByNameAndYear) {
        this.keywordGenerator = keywordGenerator;
    }

    public getName(): string {
        return `TorrentZ9 (${this.keywordGenerator.name})`;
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
                `Skipped TorrentZ9 because ${mediaMetaInfo.mediaInfo.contentType}, ${this.keywordGenerator.name} is not supported`,
            );
            return [];
        }

        const response = await this.torrentZ9Client.get(
            `search?keyword=${this.keywordGenerator.generate(mediaMetaInfo)}`,
        );
        const torrents = scrapeTorrents({
            rawDocument: response.data,
            cssSelector: "table.table tbody tr",
            titleSelector: "td a",
            hashSelector: "td a",
            seedersSelector: "td span.text-seeders",
            sizeSelector: "td:nth-of-type(2)",
        });

        console.debug(
            `Found ${torrents.length} from TorrentZ9, ${this.keywordGenerator.name}`,
        );
        return torrents;
    }
}
