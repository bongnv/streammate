import { FILE_SIZE_MAX, FILE_SIZE_MIN } from "../common/constants";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { CachedFile, StreamInfo } from "../model/stream";
import { parseMetadata } from "./torrent-parser";
import { DebridService } from "./types";

export class TorBoxService implements DebridService {
    public buildStreams(torrents: EnrichedTorrent[]): StreamInfo[] {
        const cachedFiles = this.getCachedFiles(torrents);
        return torrents
            .map((torrent) =>
                this.buildStream(torrent, cachedFiles.get(torrent.hash) || []),
            )
            .filter((torrent) => !!torrent);
    }

    private getCachedFiles(
        torrents: EnrichedTorrent[],
    ): Map<string, CachedFile[]> {
        const hashes = torrents.map((torrent) => torrent.hash);
        console.debug(`Fetching cached files for ${hashes}`);
        return new Map();
    }

    private buildStream(
        torrent: EnrichedTorrent,
        cachedFiles: CachedFile[],
    ): StreamInfo | undefined {
        if (cachedFiles.length == 0) {
            return {
                ...torrent,
            };
        }

        const mediaInfo = torrent.mediaInfo;
        const cachedFile = this.findCachedFile(cachedFiles, mediaInfo);
        if (!cachedFile) {
            return undefined;
        }

        if (
            cachedFile.size < FILE_SIZE_MIN ||
            cachedFile.size > FILE_SIZE_MAX
        ) {
            console.debug(
                `Excluded ${torrent.hash}, ${torrent.name} due to size of the cached file ${cachedFile.size}.`,
            );
            return undefined;
        }

        const oldMetadata = torrent.metadata;
        const metadata = parseMetadata(cachedFile.name);
        return {
            ...torrent,
            metadata: {
                ...oldMetadata,
                color: Math.max(metadata.color, oldMetadata.color),
                source: Math.max(metadata.source, oldMetadata.color),
                videoCodec: Math.max(
                    metadata.videoCodec,
                    oldMetadata.videoCodec,
                ),
                resolution: Math.max(
                    metadata.resolution,
                    oldMetadata.resolution,
                ),
            },
            cachedFile: cachedFile,
        };
    }

    private findCachedFile(
        cachedFiles: CachedFile[],
        mediaInfo: MediaInfo,
    ): CachedFile | undefined {
        console.debug(
            `Find cached file for ${mediaInfo.imdbId} in ${cachedFiles}`,
        );
        return undefined;
    }
}
