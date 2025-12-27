import { MediaInfo } from "../model/media-info";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { TorrentProvider } from "../provider/types";
import { FILE_SIZE_MIN, SEEDS_MAX } from "../common/constants";

export class TorrentService {
    private readonly providers: TorrentProvider[];

    constructor(providers: TorrentProvider[] = []) {
        this.providers = providers;
    }

    public async fetchTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const allPromises = this.providers.map((provider, index) =>
            provider
                .fetchTorrents(mediaInfo)
                .then((torrents) => ({
                    provider,
                    index,
                    torrents,
                    success: true as const,
                }))
                .catch((error) => ({
                    provider,
                    index,
                    error,
                    success: false as const,
                })),
        );

        const results = await Promise.all(allPromises);
        const allTorrents = results.flatMap((result) => {
            if (result.success) {
                return result.torrents;
            }

            const providerName =
                result.provider.constructor.name || `Provider ${result.index}`;
            console.error(
                `Failed to load torrents from ${providerName} (${mediaInfo.imdbCode}):`,
                result.error?.message || result.error,
            );
            if (result.error?.stack) {
                console.debug(
                    `${providerName} stack trace:`,
                    result.error.stack,
                );
            }
            return [];
        });

        return this.mergeTorrents(allTorrents).filter((torrent) =>
            this.isTorrentOk(torrent),
        );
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
                    seeds: Math.min(
                        Math.max(existingTorrent.seeds, torrent.seeds),
                        SEEDS_MAX,
                    ),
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

    private isTorrentOk(torrent: EnrichedTorrent): boolean {
        if (torrent.size < FILE_SIZE_MIN) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} due to torrent size is too small.`,
            );
            return false;
        }

        return true;
    }
}
