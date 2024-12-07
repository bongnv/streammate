import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { TorrentProvider, TorrentSearchProvider } from "../provider/types";
import { MediaMetaService } from "./media-meta-service";

export class TorrentService {
    private readonly providers: TorrentProvider[];
    private readonly searchProviders: TorrentSearchProvider[];
    private readonly mediaMetaService: MediaMetaService;

    constructor(
        mediaMetaService: MediaMetaService,
        providers: TorrentProvider[] = [],
        searchProviders: TorrentSearchProvider[] = [],
    ) {
        this.mediaMetaService = mediaMetaService;
        this.providers = providers;
        this.searchProviders = searchProviders;
    }

    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const providerPromises = this.providers.map((provider) =>
            provider.fetchTorrents(mediaInfo),
        );
        const metaInfo = await this.mediaMetaService.fetchMetaInfo(mediaInfo);
        console.debug("Found metaInfo:", metaInfo);
        const searchPromises = this.searchProviders.map((searchProvider) =>
            searchProvider.searchTorrents(metaInfo),
        );
        const allTorrents = (
            await Promise.allSettled([...providerPromises, ...searchPromises])
        )
            .map((result) => {
                if (result.status == "fulfilled") {
                    return result.value;
                }

                console.info(`Failed to load torrents: ${result.reason}`);
                return [];
            })
            .flat();
        return this.mergeTorrents(allTorrents);
    }

    private mergeTorrents(torrents: EnrichedTorrent[]): EnrichedTorrent[] {
        const torrentsByHash = new Map<string, EnrichedTorrent>();
        for (const torrent of torrents) {
            const existingTorrent = torrentsByHash.get(torrent.hash);
            if (existingTorrent) {
                console.debug(
                    `Merge ${existingTorrent.name} with ${torrent.name} for ${torrent.hash}`,
                );
                torrentsByHash.set(torrent.hash, {
                    ...existingTorrent,
                    seeds: Math.max(existingTorrent.seeds, torrent.seeds),
                    size: Math.max(existingTorrent.size, torrent.size),
                    name:
                        existingTorrent.name.length > torrent.name.length
                            ? existingTorrent.name
                            : torrent.name,
                    metadata:
                        existingTorrent.name.length > torrent.name.length
                            ? existingTorrent.metadata
                            : torrent.metadata,
                });
            } else {
                torrentsByHash.set(torrent.hash, torrent);
            }
        }

        return [...torrentsByHash.values()];
    }
}
