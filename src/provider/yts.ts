import { HttpClient } from "../common/http-client";
import { REQUEST_TIMEOUT } from "../common/constants";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { parseMetadata } from "../service/torrent-parser";
import { TorrentProvider } from "./types";
import { SearchType } from "../common/types";

interface YTSTorrent {
    hash: string;
    quality: string;
    type: string;
    video_codec: string;
    audio_channels: string;
    is_repack: string;
    size_bytes: number;
    seeds: number;
}

interface YTSMovie {
    title: string;
    year: number;
    torrents?: YTSTorrent[];
}

interface YTSResponse {
    data?: {
        movie?: YTSMovie;
    };
}

export class YTSProvider implements TorrentProvider {
    private readonly httpClient = new HttpClient({
        baseURL: "https://yts.lt/api/v2",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "YTS";
    }

    public async fetchTorrents(
        searchType: SearchType,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        // YTS only supports movie torrents
        if (searchType !== SearchType.MOVIE) {
            return [];
        }

        return this.fetchMovieTorrents(mediaInfo);
    }

    private async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.httpClient.get(
            `/movie_details.json?imdb_id=${mediaInfo.imdbCode}`,
        );
        const data = (await response.json()) as YTSResponse;
        const movie = data?.data?.movie;

        if (!movie) {
            return [];
        }

        const torrents: EnrichedTorrent[] = (movie.torrents || []).map(
            (item: YTSTorrent): EnrichedTorrent => {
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
