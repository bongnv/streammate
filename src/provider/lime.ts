import axios from "axios";

import { TorrentSearchProvider } from "./types";
import { Torrent } from "../model/enriched-torrent";
import { MediaMetaInfo } from "../model/media-info";
import { scrapeTorrents } from "./scrape-helper";
import { REQUEST_TIMEOUT, CLIENT_USER_AGENT } from "../common/constants";
import { keywordByNameAndYear, KeywordFunc } from "./keyword-generator";

const MAX_PAGES: number = 3;
const SIZE_PER_PAGE: number = 40;

export class LimeSearchProvider implements TorrentSearchProvider {
    private readonly generateKeyword: KeywordFunc;
    private readonly limeClient = axios.create({
        baseURL: "https://www.limetorrents.lol",
        timeout: REQUEST_TIMEOUT,
        headers: {
            "User-Agent": CLIENT_USER_AGENT,
        },
    });

    constructor(keywordFn: KeywordFunc = keywordByNameAndYear) {
        this.generateKeyword = keywordFn;
    }

    public async searchTorrents(
        mediaMetaInfo: MediaMetaInfo,
    ): Promise<Torrent[]> {
        const allTorrents: Torrent[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
            const response = await this.limeClient.get(
                `/search/all/${this.generateKeyword(mediaMetaInfo)}/seeds/${page}/`,
            );
            const torrents = scrapeTorrents({
                rawDocument: response.data,
                cssSelector: "#content table.table2 tbody tr",
                titleSelector: "td div.tt-name a:nth-of-type(2)",
                hashSelector: "td div.tt-name a",
                seedersSelector: "td.tdseed",
                sizeSelector: "td:nth-of-type(3)",
            });
            allTorrents.push(...torrents);
            if (torrents.length < SIZE_PER_PAGE) {
                console.debug(
                    `Got only ${torrents.length} from page ${page} so break early.`,
                );
                break;
            }
        }

        console.debug(`Got ${allTorrents.length} from Lime`);
        return allTorrents;
    }
}
