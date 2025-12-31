import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentProvider } from "./types";
import { parseMetadata } from "../service/torrent-parser";
import { ScrapingAntClient } from "../client/scrapingant-client";
import { SearchType } from "../common/types";

interface EztvTorrent {
    hash: string;
    filename: string;
    title: string;
    season: string;
    episode: string;
    seeds: number;
    size_bytes: string;
}

export class EztvProvider implements TorrentProvider {
    private readonly limit = 100;
    private readonly maxPages = 2;

    constructor(private readonly scrapingAntClient: ScrapingAntClient) {}

    public getName(): string {
        return "EZTV";
    }

    public async fetchTorrents(
        searchType: SearchType,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        // EZTV only supports complete series torrents
        if (searchType !== SearchType.COMPLETE_SERIES) {
            return [];
        }

        return this.fetchCompleteSeriesTorrents(mediaInfo);
    }

    private async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const allTorrents: EnrichedTorrent[] = [];

        for (let page = 1; page <= this.maxPages; page++) {
            try {
                const imdbId = mediaInfo.imdbCode.replace(/^tt/, "");
                const url = `https://eztv.yt/api/get-torrents?imdb_id=${imdbId}&limit=${this.limit}&page=${page}`;
                const response = await this.scrapingAntClient.get(url);

                const data = (await response.json()) as {
                    torrents?: EztvTorrent[];
                };

                if (!data.torrents || data.torrents.length === 0) {
                    break;
                }

                const torrents = data.torrents.map((torrent: EztvTorrent) => ({
                    hash: torrent.hash.toLowerCase(),
                    name: torrent.title,
                    size: parseInt(torrent.size_bytes),
                    seeds: torrent.seeds,
                    mediaInfo: mediaInfo,
                    metadata: parseMetadata(torrent.title),
                }));

                allTorrents.push(...torrents);

                // If we got less than limit, no more pages available
                if (data.torrents.length < this.limit) {
                    break;
                }
            } catch (error) {
                console.error(
                    `[${this.getName()}] Error fetching page ${page}:`,
                    error,
                );
                break;
            }
        }

        console.debug(`Got ${allTorrents.length} from EZTV`);
        return allTorrents;
    }
}
