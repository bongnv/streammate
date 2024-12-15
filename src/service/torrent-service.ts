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
        const allPromises = this.providers.map((provider) =>
            provider.fetchTorrents(mediaInfo),
        );
        const allTorrents = (await Promise.allSettled(allPromises))
            .map((result) => {
                if (result.status == "fulfilled") {
                    return result.value;
                }

                console.info(`Failed to load torrents: ${result.reason}`);
                return [];
            })
            .flat();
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
                    seeds: Math.max(
                        existingTorrent.seeds,
                        torrent.seeds,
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
