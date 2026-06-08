import { HttpClient } from "../common/http-client";
import { TorrentSearchProvider } from "./types";
import { Torrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { scrapeTorrents } from "./scrape-helper";
import { REQUEST_TIMEOUT, CLIENT_USER_AGENT } from "../common/constants";

export class LimeSearchProvider implements TorrentSearchProvider {
    private readonly limeClient = new HttpClient({
        baseURL: "https://www.limetorrents.lol",
        timeout: REQUEST_TIMEOUT,
        headers: {
            "User-Agent": CLIENT_USER_AGENT,
        },
    });

    public getName(): string {
        return "Lime";
    }

    public async searchTorrents(
        keyword: string,
        _mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const response = await this.limeClient.get(
            `/search/all/${keyword}/seeds/`,
        );
        const html = await response.text();
        const torrents = await scrapeTorrents({
            rawDocument: html,
            cssSelector: "#content table.table2 tbody tr",
            titleSelector: "td div.tt-name a:nth-of-type(2)",
            hashSelector: "td div.tt-name a",
            seedersSelector: "td.tdseed",
            sizeSelector: "td:nth-of-type(3)",
        });

        console.debug(`Got ${torrents.length} from Lime`);
        return torrents;
    }
}
