import { Manifest } from "../model/manifest";
import { ContentType, MediaInfo } from "../model/media-info";
import { IndexService } from "./index-service";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { IndexedTorrent } from "../model/indexed-torrent";
import { parseMetadata } from "./torrent-parser";
import { compareStream, filterTorrents, isMetadataOk } from "./torrent-filter";
import { DebridService, GetStreamsResponse } from "./types";
import { toGetStreamsResponse } from "./mapper";
import { TorrentService } from "./torrent-service";
import { INDEX_FRESH_DURATION } from "../common/constants";

export class AddonService {
    private readonly indexService: IndexService;
    private readonly debridService: DebridService;
    private readonly torrentService: TorrentService;

    constructor({
        indexService,
        debridService,
        torrentService,
    }: {
        indexService: IndexService;
        debridService: DebridService;
        torrentService: TorrentService;
    }) {
        this.indexService = indexService;
        this.debridService = debridService;
        this.torrentService = torrentService;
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

    public async getStreams(
        appBaseUrl: string,
        mediaInfo: MediaInfo,
    ): Promise<GetStreamsResponse> {
        console.debug("mediaInfo: ", mediaInfo);
        const { candidates, isDataFresh } =
            await this.fetchCandidates(mediaInfo);

        const filteredCandidates = filterTorrents(candidates);
        console.debug(`Got ${filteredCandidates.length} candidates`);
        const streams = (
            await this.debridService.buildStreams(filteredCandidates)
        )
            .filter((stream) => isMetadataOk(stream))
            .sort(compareStream);

        // Only cache if there are results AND data is fresh
        const shouldCache = streams.length > 0 && isDataFresh;
        return toGetStreamsResponse(appBaseUrl, streams, shouldCache);
    }

    public async getDownloadLink({
        hash,
        season,
        episode,
    }: {
        hash: string;
        season: number;
        episode: number;
    }): Promise<string> {
        return this.debridService.buildDownloadLink({ hash, season, episode });
    }

    private async fetchCandidates(
        mediaInfo: MediaInfo,
    ): Promise<{ candidates: EnrichedTorrent[]; isDataFresh: boolean }> {
        const indexedTorrentsPromise = this.indexService.getIndexedTorrents(
            mediaInfo.imdbId,
        );
        const lastIndexedAt = await this.indexService.getLastIndexedAt(
            mediaInfo.imdbId,
        );
        const freshCutOff = new Date(
            new Date().getTime() - INDEX_FRESH_DURATION,
        );

        if (!lastIndexedAt) {
            console.debug(`Load all torrents and index`);
            this.indexService.markIndexed(mediaInfo.imdbId);
            const torrents = await this.torrentService.fetchTorrents(mediaInfo);
            const indexedTorrents = await indexedTorrentsPromise;
            this.indexService.indexTorrents(torrents, indexedTorrents);
            return {
                candidates: [
                    ...torrents,
                    ...this.indexedToEnrichedTorrents(
                        indexedTorrents,
                        mediaInfo,
                    ),
                ],
                isDataFresh: false,
            };
        }

        if (lastIndexedAt > freshCutOff) {
            console.debug(`Indexed data is still new: ${lastIndexedAt}`);
            return {
                candidates: this.indexedToEnrichedTorrents(
                    await indexedTorrentsPromise,
                    mediaInfo,
                ),
                isDataFresh: true,
            };
        }

        console.debug(`index torrents async`);
        this.indexService.markIndexed(mediaInfo.imdbId);
        const fetchTorrentsPromise =
            this.torrentService.fetchTorrents(mediaInfo);
        const indexedTorrents = await indexedTorrentsPromise;
        fetchTorrentsPromise.then((torrents) => {
            this.indexService.indexTorrents(torrents, indexedTorrents);
        });
        return {
            candidates: this.indexedToEnrichedTorrents(
                indexedTorrents,
                mediaInfo,
            ),
            isDataFresh: false,
        };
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
