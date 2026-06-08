import { TorrentSearchProvider } from "./types";
import { Torrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { scrapeTorrents } from "./scrape-helper";
import { MagnetDBClient } from "../client/magnetdb-client";

export class MagnetDBSearchProvider implements TorrentSearchProvider {
    private readonly magnetDBClient: MagnetDBClient;

    constructor(magnetDBClient: MagnetDBClient) {
        this.magnetDBClient = magnetDBClient;
    }

    public getName(): string {
        return "MagnetDB";
    }

    public async searchTorrents(
        keyword: string,
        _mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        // MagnetDB requires keywords to be lowercase with spaces replaced by dashes
        // URL format: /{firstLetter}/{keyword}/se/desc/ (e.g., /h/house/se/desc/)
        const formattedKeyword = keyword.toLowerCase().replace(/\s+/g, "-");
        const firstLetter = formattedKeyword.charAt(0);
        const response = await this.magnetDBClient.get(
            `/${firstLetter}/${formattedKeyword}/se/desc/`,
        );
        const html = await response.text();
        const torrents = await scrapeTorrents({
            rawDocument: html,
            cssSelector: "#content > div.fill-table > table > tbody > tr",
            titleSelector: "td.n a",
            hashSelector: "td.m a",
            seedersSelector: "td.s",
            sizeSelector: "td:nth-of-type(6)",
        });

        console.debug(`Got ${torrents.length} from MagnetDB`);
        return torrents;
    }
}
