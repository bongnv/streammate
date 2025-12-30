import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { CompleteSeriesTorrentProvider } from "./types";
import { parseMetadata } from "../service/torrent-parser";
import { ScrapingAntClient } from "../client/scrapingant-client";

interface EztvTorrent {
    hash: string;
    filename: string;
    title: string;
    season: string;
    episode: string;
    seeds: number;
    size_bytes: string;
}

export class EztvProvider implements CompleteSeriesTorrentProvider {
    private readonly limit = 100;
    private readonly maxPages = 2;

    constructor(private readonly scrapingAntClient: ScrapingAntClient) {}

    public getName(): string {
        return "EZTV";
    }

    public async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const allTorrents: EnrichedTorrent[] = [];

        for (let page = 1; page <= this.maxPages; page++) {
            try {
                const imdbId = mediaInfo.imdbCode.replace(/^tt/, "");
                const url = `https://eztv.yt/api/get-torrents?imdb_id=${imdbId}&limit=${this.limit}&page=${page}`;
                const response = await this.scrapingAntClient.get(url);

                if (
                    !response.data.torrents ||
                    response.data.torrents.length === 0
                ) {
                    break;
                }

                const torrents = response.data.torrents.map(
                    (torrent: EztvTorrent) => ({
                        hash: torrent.hash.toLowerCase(),
                        name: torrent.title,
                        size: parseInt(torrent.size_bytes),
                        seeds: torrent.seeds,
                        mediaInfo: mediaInfo,
                        metadata: parseMetadata(torrent.title),
                    }),
                );

                allTorrents.push(...torrents);

                // If we got less than limit, no more pages available
                if (response.data.torrents.length < this.limit) {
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

        console.debug(`Found ${allTorrents.length} series torrents from EZTV`);
        return allTorrents;
    }
}
