import {
    EXCLUDED_SOURCES,
    FILE_SIZE_MAX,
    FILE_SIZE_MIN,
    MAX_4K_HDR_RESULTS,
    MAX_4K_RESULTS,
    MAX_RESULTS,
    RESOLUTION_4K,
    SEEDS_MIN,
    TORRENT_SIZE_MAX,
} from "../common/constants";
import {
    EnrichedTorrent,
    Metadata,
    VideoColor,
} from "../model/enriched-torrent";
import { ContentType } from "../model/media-info";
import { StreamInfo } from "../model/stream";

export function filterTorrents(torrents: EnrichedTorrent[]): EnrichedTorrent[] {
    const foundHashes = new Set<string>();
    const filteredTorrents = torrents
        .filter((torrent) => {
            if (foundHashes.has(torrent.hash)) {
                console.debug(
                    `Excluded ${torrent.hash}, ${torrent.name} due to duplication`,
                );
                return false;
            }

            foundHashes.add(torrent.hash);
            return true;
        })
        .filter(isTorrentOk)
        .filter(isMetadataOk);

    console.debug(
        `Found ${foundHashes.size} torrents and got ${filteredTorrents.length} after filtering`,
    );

    const _4kHdrTorrents = filteredTorrents
        .filter(
            (torrent) =>
                torrent.metadata.resolution >= RESOLUTION_4K &&
                isHdr(torrent.metadata.color),
        )
        .sort(compareTorrent);
    const _4kSdrTorrents = filteredTorrents
        .filter(
            (torrent) =>
                torrent.metadata.resolution >= RESOLUTION_4K &&
                torrent.metadata.color == VideoColor.SDR,
        )
        .sort(compareTorrent);
    const otherTorrents = filteredTorrents
        .filter((torrent) => torrent.metadata.resolution < RESOLUTION_4K)
        .sort(compareTorrent);

    console.debug(
        `Found ${_4kHdrTorrents.length} 4K DHR, ${_4kSdrTorrents.length} 4K SDR and ${otherTorrents.length} others`,
    );
    const results: EnrichedTorrent[] = [];
    results.push(..._4kHdrTorrents.slice(0, MAX_4K_HDR_RESULTS));
    results.push(..._4kSdrTorrents.slice(0, MAX_4K_RESULTS - results.length));
    results.push(...otherTorrents.slice(0, MAX_RESULTS - results.length));
    return results;
}

export function compareStream(first: StreamInfo, second: StreamInfo): number {
    return (
        compareBool(!!second.cachedFile, !!first.cachedFile) ||
        compareBool(!!second.isDownloaded, !!first.isDownloaded) ||
        compareMetadata(first.metadata, second.metadata) ||
        compareSeries(first, second) ||
        (first.cachedFile
            ? compareInt(
                  second.cachedFile?.size || second.size,
                  first.cachedFile?.size || first.size,
              )
            : compareInt(second.seeds, first.seeds))
    );
}

function isHdr(color: VideoColor): boolean {
    return color == VideoColor.DV || color == VideoColor.HDR;
}

function compareMetadata(first: Metadata, second: Metadata): number {
    return (
        compareInt(second.resolution, first.resolution) ||
        compareBool(isHdr(second.color), isHdr(first.color)) ||
        compareInt(second.videoCodec, first.videoCodec)
    );
}

function compareTorrent(
    first: EnrichedTorrent,
    second: EnrichedTorrent,
): number {
    return (
        compareLastCachedAt(first, second) ||
        compareMetadata(first.metadata, second.metadata) ||
        compareSeries(first, second) ||
        compareInt(second.seeds, first.seeds)
    );
}

function compareSeries(
    first: EnrichedTorrent,
    second: EnrichedTorrent,
): number {
    if (first.mediaInfo.contentType != ContentType.SERIES) {
        return 0;
    }

    return (
        compareBool(
            second.metadata.fromSeason == 0,
            first.metadata.toSeason == 0,
        ) ||
        compareInt(
            second.metadata.toSeason - second.metadata.fromSeason,
            first.metadata.toSeason - first.metadata.fromSeason,
        ) ||
        compareBool(
            second.metadata.fromEpisode == 0,
            first.metadata.fromEpisode == 0,
        ) ||
        compareInt(
            second.metadata.toEpisode - second.metadata.fromEpisode,
            first.metadata.toEpisode - first.metadata.fromEpisode,
        )
    );
}

function compareBool(first: boolean, second: boolean): number {
    if (!first && second) {
        return -1;
    } else if (first && !second) {
        return 1;
    }

    return 0;
}

function compareInt(first: number, second: number): number {
    return first - second;
}

function isTorrentOk(torrent: EnrichedTorrent): boolean {
    if (torrent.seeds < SEEDS_MIN) {
        console.debug(
            `Excluded ${torrent.hash}, ${torrent.name} due to no seeds`,
        );
        return false;
    }

    if (
        torrent.size < FILE_SIZE_MIN ||
        torrent.size > TORRENT_SIZE_MAX ||
        (torrent.mediaInfo.contentType == ContentType.MOVIE &&
            torrent.size > FILE_SIZE_MAX)
    ) {
        console.debug(
            `Excluded ${torrent.hash}, ${torrent.name} due to file size ${torrent.size}`,
        );
        return false;
    }

    return true;
}

function compareLastCachedAt(
    first: EnrichedTorrent,
    second: EnrichedTorrent,
): number {
    return compareInt(
        second.lastCachedAt?.getTime() || 0,
        first.lastCachedAt?.getTime() || 0,
    );
}

export function isMetadataOk(torrent: EnrichedTorrent): boolean {
    if (torrent.metadata.is3D) {
        console.debug(`Excluded ${torrent.name}, ${torrent.hash} due to 3D.`);
        return false;
    }

    if (EXCLUDED_SOURCES.has(torrent.metadata.source)) {
        console.debug(
            `Excluded ${torrent.name}, ${torrent.hash} due to source ${torrent.metadata.source}`,
        );
        return false;
    }

    return isSeasonOk(torrent) && isEpisodeOk(torrent);
}

function isSeasonOk(torrent: EnrichedTorrent): boolean {
    if (torrent.mediaInfo.contentType != ContentType.SERIES) {
        return true;
    }

    const season = torrent.mediaInfo.season;
    if (
        torrent.metadata.fromSeason > 0 &&
        season < torrent.metadata.fromSeason
    ) {
        console.debug(
            `Excluded ${torrent.name} due to different season ${torrent.metadata.fromSeason}`,
        );
        return false;
    }

    if (torrent.metadata.toSeason > 0 && season > torrent.metadata.toSeason) {
        console.debug(
            `Excluded ${torrent.name} due to different season ${torrent.metadata.toSeason}`,
        );
        return false;
    }

    return true;
}

function isEpisodeOk(torrent: EnrichedTorrent): boolean {
    if (torrent.mediaInfo.contentType != ContentType.SERIES) {
        return true;
    }

    const episode = torrent.mediaInfo.episode;
    if (
        torrent.metadata.fromEpisode > 0 &&
        episode < torrent.metadata.fromEpisode
    ) {
        console.debug(
            `Excluded ${torrent.name} due to different episode ${torrent.metadata.fromEpisode}`,
        );
        return false;
    }

    if (
        torrent.metadata.toEpisode > 0 &&
        episode > torrent.metadata.toEpisode
    ) {
        console.debug(
            `Excluded ${torrent.name} due to different episode ${torrent.metadata.toEpisode}`,
        );
        return false;
    }

    return true;
}
