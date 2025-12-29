import axios, { AxiosInstance } from "axios";

import { EnrichedTorrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import { TorrentProvider } from "./types";
import { REQUEST_TIMEOUT } from "../common/constants";
import { parseMetadata } from "../service/torrent-parser";
import { parseBytes } from "../common/utils";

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
    private readonly torrentioClient: AxiosInstance = axios.create({
        baseURL: "https://torrentio.strem.fun",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "Torrentio";
    }

    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const movieToken =
            mediaInfo.contentType == ContentType.MOVIE
                ? `movie/${mediaInfo.imdbCode}`
                : `series/${mediaInfo.imdbCode}:${mediaInfo.season}:${mediaInfo.episode}`;
        const response = await this.torrentioClient.get(
            `/qualityfilter=threed,scr,cam/stream/${movieToken}.json`,
        );
        const torrents = response.data.streams.map(
            (item: { infoHash: string; title: string }) =>
                parseTorrentioItem({
                    hash: item.infoHash,
                    title: item.title,
                    mediaInfo: mediaInfo,
                }),
        );
        console.debug(`Found ${torrents.length} from Torrentio`);
        return torrents;
    }
}
