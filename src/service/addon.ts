import { Manifest } from "../model/manifest";
import { ContentType, MediaInfo } from "../model/media-info";
import { IndexService } from "./indexed";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { IndexedTorrent } from "../model/indexed-torrent";
import { parseMetadata } from "./torrent-parser";
import { filterTorrents } from "./torrent-filter";

type StreamBehaviorHints = {
    filename: string;
    bingeGroup: string;
    videoSize: number;
};

type StreamItem = {
    url: string;
    name: string;
    title: string;
    behaviorHints?: StreamBehaviorHints;
};

type GetStreamsResponse = {
    streams: StreamItem[];
};

const FRESH_INDEX_DURATION = 4 * 60 * 60 * 1000; // 4 hours

export class AddonService {
    private readonly indexService: IndexService;

    constructor({ indexService }: { indexService: IndexService }) {
        this.indexService = indexService;
    }

    public getManifest(): Manifest {
        return {
            id: "stremio.addon.streammate",
            name: "Stream Mate",
            description: "An addon for streaming movies and shows in Stremio",
            version: "1.0.0",
            idPrefixes: ["tt"],
            behaviorHints: {
                configurable: false,
                configurationRequired: false,
            },
            catalogs: [],
            types: [ContentType.MOVIE, ContentType.SERIES],
            resources: [
                {
                    name: "stream",
                    types: [ContentType.MOVIE, ContentType.SERIES],
                    idPrefixes: ["tt"],
                },
            ],
        };
    }

    public async getStreams(mediaInfo: MediaInfo): Promise<GetStreamsResponse> {
        console.debug("mediaInfo: ", mediaInfo);
        const candidates = filterTorrents(
            await this.fetchCandidates(mediaInfo),
        );
        console.debug(`Got ${candidates.length} candidates: ${candidates}`);

        return {
            streams: [],
        };
    }

    private async fetchCandidates(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        console.debug("mediaInfo: ", mediaInfo);
        const indexedTorrentsPromise = this.indexService.getIndexedTorrents(
            mediaInfo.imdbId,
        );
        const lastIndexedAt = await this.indexService.getLastIndexedAt(
            mediaInfo.imdbId,
        );
        const freshCutOff = new Date(
            new Date().getTime() - FRESH_INDEX_DURATION,
        );

        if (!lastIndexedAt) {
            console.debug(`Load all torrents and index`);
            return [];
        }

        if (lastIndexedAt > freshCutOff) {
            console.debug(`Indexed data is still new: ${lastIndexedAt}`);
            return this.indexedToEnrichedTorrents(
                await indexedTorrentsPromise,
                mediaInfo,
            );
        }

        console.debug(`index torrents async`);
        return this.indexedToEnrichedTorrents(
            await indexedTorrentsPromise,
            mediaInfo,
        );
    }

    private indexedToEnrichedTorrents(
        indexedTorrents: IndexedTorrent[],
        mediaInfo: MediaInfo,
    ): EnrichedTorrent[] {
        return indexedTorrents
            .map((indexedTorrent) => ({
                hash: indexedTorrent._id,
                name: indexedTorrent.name,
                seeds: indexedTorrent.seeders,
                size: indexedTorrent.size,
            }))
            .map((torrent) => this.toEnrichedTorrent(torrent, mediaInfo));
    }

    private toEnrichedTorrent(
        torrent: Torrent,
        mediaInfo: MediaInfo,
    ): EnrichedTorrent {
        return {
            ...torrent,
            metadata: parseMetadata(torrent.name),
            mediaInfo: mediaInfo,
        };
    }
}
