import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { MovieTorrentProvider, EpisodeTorrentProvider } from "./types";
import { parseMetadata } from "../service/torrent-parser";
import { parseBytes } from "../common/utils";
import { ScrapingAntClient } from "../client/scrapingant-client";

interface TorrentioStream {
    infoHash: string;
    title: string;
}

interface TorrentioResponse {
    streams: TorrentioStream[];
}

function parseTorrentioItem({
    hash,
    title,
    mediaInfo,
}: {
    hash: string;
    title: string;
    mediaInfo: MediaInfo;
}): EnrichedTorrent {
    const lines = title.split("\n");
    const sizeMatcher = title.match(/💾 ([0-9\\.]+ [GMK]B)/i);
    const size = sizeMatcher ? parseBytes(sizeMatcher[1]) : 0;
    const seederMatcher = title.match(/👤 ([0-9]+)/i);
    const seeders = seederMatcher ? parseInt(seederMatcher[1]) : 0;
    return {
        hash: hash.toLowerCase(),
        name: lines[0],
        size: size,
        seeds: seeders,
        mediaInfo: mediaInfo,
        metadata: parseMetadata(lines[0]),
    };
}

export class TorrentioProvider
    implements MovieTorrentProvider, EpisodeTorrentProvider
{
    private static readonly BASE_URL = "https://torrentio.strem.fun";

    constructor(private readonly scrapingAntClient: ScrapingAntClient) {}

    public getName(): string {
        return "Torrentio";
    }

    public async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const url = `${TorrentioProvider.BASE_URL}/qualityfilter=threed,scr,cam/stream/movie/${mediaInfo.imdbCode}.json`;
        const response = await this.scrapingAntClient.get(url);
        const data = (await response.json()) as TorrentioResponse;
        const torrents = data.streams.map((item) =>
            parseTorrentioItem({
                hash: item.infoHash,
                title: item.title,
                mediaInfo: mediaInfo,
            }),
        );
        console.debug(`Found ${torrents.length} movies from Torrentio`);
        return torrents;
    }

    public async fetchEpisodeTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const url = `${TorrentioProvider.BASE_URL}/qualityfilter=threed,scr,cam/stream/series/${mediaInfo.imdbCode}:${mediaInfo.season}:${mediaInfo.episode}.json`;
        const response = await this.scrapingAntClient.get(url);
        const data = (await response.json()) as TorrentioResponse;
        const torrents = data.streams.map((item) =>
            parseTorrentioItem({
                hash: item.infoHash,
                title: item.title,
                mediaInfo: mediaInfo,
            }),
        );
        console.debug(`Found ${torrents.length} episodes from Torrentio`);
        return torrents;
    }
}
