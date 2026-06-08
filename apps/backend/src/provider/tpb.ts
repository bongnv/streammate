import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MovieTorrentProvider, CompleteSeriesTorrentProvider } from "./types";
import { safeParseInt } from "../common/utils";
import { parseMetadata } from "../service/torrent-parser";
import { TPBClient } from "../client/tpb-client";

export class TPBProvider
    implements MovieTorrentProvider, CompleteSeriesTorrentProvider
{
    private readonly tpbClient: TPBClient;

    constructor(tpbClient: TPBClient) {
        this.tpbClient = tpbClient;
    }

    public getName(): string {
        return "TPB";
    }

    public async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo);
        console.debug(`Found ${torrents.length} movies from TPB`);
        return torrents;
    }

    public async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo);
        console.debug(`Found ${torrents.length} complete series from TPB`);
        return torrents;
    }

    private async fetchAllTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.tpbClient.get(
            `/q.php?q=${mediaInfo.imdbCode}&orderBy=seeds&sortBy=desc`,
        );

        const data = (await response.json()) as Array<{
            info_hash: string;
            name: string;
            seeders: string;
            size: string;
        }>;

        const torrents: EnrichedTorrent[] = (data || []).map(
            ({
                info_hash: hash,
                name,
                seeders,
                size,
            }: {
                info_hash: string;
                name: string;
                seeders: string;
                size: string;
            }) => ({
                hash: hash.toLowerCase(),
                name,
                seeds: safeParseInt(seeders),
                size: safeParseInt(size),
                mediaInfo: mediaInfo,
                metadata: parseMetadata(name),
            }),
        );
        return torrents;
    }
}
