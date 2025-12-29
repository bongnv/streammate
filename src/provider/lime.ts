import axios from "axios";

import { TorrentSearchProvider } from "./types";
import { Torrent } from "../model/enriched-torrent";
import { MediaMetaInfo } from "../model/media-info";
import { scrapeTorrents } from "./scrape-helper";
import { REQUEST_TIMEOUT, CLIENT_USER_AGENT } from "../common/constants";
import { keywordByNameAndYear, KeyworkStrategy } from "./keyword-generator";

export class LimeSearchProvider implements TorrentSearchProvider {
    private readonly keywordGenerator: KeyworkStrategy;
    private readonly limeClient = axios.create({
        baseURL: "https://www.limetorrents.lol",
        timeout: REQUEST_TIMEOUT,
        headers: {
            "User-Agent": CLIENT_USER_AGENT,
        },
    });

    constructor(keywordGenerator: KeyworkStrategy = keywordByNameAndYear) {
        this.keywordGenerator = keywordGenerator;
    }

    public getName(): string {
        return `Lime (${this.keywordGenerator.name})`;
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
                `Skipped Lime because ${mediaMetaInfo.mediaInfo.contentType}, ${this.keywordGenerator.name} is not supported`,
            );
            return [];
        }

        const response = await this.limeClient.get(
            `/search/all/${this.keywordGenerator.generate(mediaMetaInfo)}/seeds/`,
        );
        const torrents = scrapeTorrents({
            rawDocument: response.data,
            cssSelector: "#content table.table2 tbody tr",
            titleSelector: "td div.tt-name a:nth-of-type(2)",
            hashSelector: "td div.tt-name a",
            seedersSelector: "td.tdseed",
            sizeSelector: "td:nth-of-type(3)",
        });

        console.debug(
            `Got ${torrents.length} from Lime, ${this.keywordGenerator.name}`,
        );
        return torrents;
    }
}
