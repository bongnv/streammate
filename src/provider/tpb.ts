import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { TorrentProvider } from "./types";
import { safeParseInt } from "../common/utils";
import { parseMetadata } from "../service/torrent-parser";
import { TPBClient } from "../client/tpb-client";
import { SearchType } from "../common/types";

export class TPBProvider implements TorrentProvider {
    private readonly tpbClient: TPBClient;

    constructor(tpbClient: TPBClient) {
        this.tpbClient = tpbClient;
    }

    public getName(): string {
        return "TPB";
    }

    public async fetchTorrents(
        searchType: SearchType,
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        // TPB supports both movies and complete series
        if (
            searchType !== SearchType.MOVIE &&
            searchType !== SearchType.COMPLETE_SERIES
        ) {
            return [];
        }

        const torrents = await this.fetchAllTorrents(mediaInfo);
        const typeName =
            searchType === SearchType.MOVIE ? "movies" : "torrents";
        console.debug(`Found ${torrents.length} ${typeName} from TPB`);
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
