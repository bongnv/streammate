import axios from "axios";

import { REQUEST_TIMEOUT } from "../common/constants";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import { parseMetadata } from "../service/torrent-parser";
import { TorrentProvider } from "./types";

export class YTSProvider implements TorrentProvider {
    private readonly httpClient = axios.create({
        baseURL: "https://yts.mx/api/v2",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "YTS";
    }

    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        if (mediaInfo.contentType != ContentType.MOVIE) {
            return [];
        }

        const response = await this.httpClient.get(
            `/movie_details.json?imdb_id=${mediaInfo.imdbCode}`,
        );
        const movie = response.data.data?.movie || {};
        const torrents: EnrichedTorrent[] = (movie.torrents || []).map(
            (item: {
                hash: string;
                quality: string;
                type: string;
                video_codec: string;
                audio_channels: string;
                is_repack: string;
                size_bytes: number;
                seeds: number;
            }): EnrichedTorrent => {
                const repackText = item.is_repack == "1" ? " [REPACK]" : "";
                const name = `${movie.title} (${movie.year}) [${item.quality}] [${item.type}] [${item.video_codec}] [${item.audio_channels}] [YTS.MX]${repackText}`;
                const metadata = parseMetadata(name);
                return {
                    hash: item.hash.toLowerCase(),
                    name: name,
                    seeds: item.seeds,
                    size: item.size_bytes,
                    mediaInfo: mediaInfo,
                    metadata: metadata,
                };
            },
        );
        console.debug(`Loaded ${torrents.length} from YTS`);
        return torrents;
    }
}
