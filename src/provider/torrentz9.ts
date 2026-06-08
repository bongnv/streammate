import { HttpClient } from "../common/http-client";
import { CLIENT_USER_AGENT, REQUEST_TIMEOUT } from "../common/constants";
import { Torrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentSearchProvider } from "./types";
import { scrapeTorrents } from "./scrape-helper";

export class TorrentZ9SearchProvider implements TorrentSearchProvider {
    private readonly torrentZ9Client = new HttpClient({
        baseURL: "https://torrentz9.org",
        timeout: REQUEST_TIMEOUT,
        headers: {
            "User-Agent": CLIENT_USER_AGENT,
        },
    });

    public getName(): string {
        return "TorrentZ9";
    }

    public async searchTorrents(
        keyword: string,
        _mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const response = await this.torrentZ9Client.get(
            `search?keyword=${keyword}`,
        );
        const html = await response.text();
        const torrents = await scrapeTorrents({
            rawDocument: html,
            cssSelector: "table.table tbody tr",
            titleSelector: "td a",
            hashSelector: "td a",
            seedersSelector: "td span.text-seeders",
            sizeSelector: "td:nth-of-type(2)",
        });

        console.debug(`Found ${torrents.length} from TorrentZ9`);
        return torrents;
    }
}
