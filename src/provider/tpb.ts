import axios from "axios";

import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import {
    MovieTorrentProvider,
    CompleteSeriesTorrentProvider,
} from "./types";
import { REQUEST_TIMEOUT } from "../common/constants";
import { safeParseInt } from "../common/utils";
import { parseMetadata } from "../service/torrent-parser";

export class TPBProvider
    implements MovieTorrentProvider, CompleteSeriesTorrentProvider
{
    private readonly tpbClient = axios.create({
        baseURL: "https://apibay.org",
        timeout: REQUEST_TIMEOUT,
    });

    public getName(): string {
        return "TPB";
    }

    private async fetchAllTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const response = await this.tpbClient.get(
            `/q.php?q=${mediaInfo.imdbCode}&orderBy=seeds&sortBy=desc`,
        );
        const torrents: EnrichedTorrent[] = (response.data || []).map(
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
        console.debug(`Found ${torrents.length} torrents from TPB`);
        return torrents;
    }

}
