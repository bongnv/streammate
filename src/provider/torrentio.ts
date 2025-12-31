import { HttpClient } from "../common/http-client";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { TorrentProvider } from "./types";
import { REQUEST_TIMEOUT } from "../common/constants";
import { parseMetadata } from "../service/torrent-parser";
import { parseBytes } from "../common/utils";
import { SearchType } from "../common/types";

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

export class TorrentioProvider implements TorrentProvider {
    private readonly torrentioClient: HttpClient = new HttpClient({
        baseURL: "https://torrentio.strem.fun",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "Torrentio";
    }

    public async fetchTorrents(
        searchType: SearchType,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        switch (searchType) {
            case SearchType.MOVIE:
                return this.fetchMovieTorrents(mediaInfo);
            case SearchType.EPISODE:
                return this.fetchEpisodeTorrents(mediaInfo);
            default:
                return [];
        }
    }

    private async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.torrentioClient.get(
            `/qualityfilter=threed,scr,cam/stream/movie/${mediaInfo.imdbCode}.json`,
        );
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

    private async fetchEpisodeTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.torrentioClient.get(
            `/qualityfilter=threed,scr,cam/stream/series/${mediaInfo.imdbCode}:${mediaInfo.season}:${mediaInfo.episode}.json`,
        );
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
