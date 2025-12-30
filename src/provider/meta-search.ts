import { HttpClient } from "../common/http-client";
import { MediaInfo, MediaMetaInfo, ContentType } from "../model/media-info";
import {
    MovieTorrentProvider,
    CompleteSeriesTorrentProvider,
    SeasonPackTorrentProvider,
    EpisodeTorrentProvider,
    TorrentSearchProvider,
    TorrentCacheProvider,
} from "./types";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { parseMetadata } from "../service/torrent-parser";
import { REQUEST_TIMEOUT } from "../common/constants";
import {
    keywordByNameAndYear,
    keywordByNameOnly,
    keywordBySeason,
    keywordByEpisode,
} from "./keyword-generator";

function normalizeTitle(s: string): string {
    return s
        .replaceAll(/[^\w]+/gi, "")
        .replaceAll("_", "")
        .toLowerCase();
}

interface CinemetaMeta {
    name?: string;
    releaseInfo?: string;
    year?: string | number;
}

interface CinemetaResponse {
    meta?: CinemetaMeta;
}

export class MetaSearchProvider
    implements
        MovieTorrentProvider,
        CompleteSeriesTorrentProvider,
        SeasonPackTorrentProvider,
        EpisodeTorrentProvider
{
    private readonly metaClient: HttpClient;
    private readonly searchProviders: TorrentSearchProvider[];
    private readonly cacheProviders: TorrentCacheProvider[];

    constructor(
        searchProviders: TorrentSearchProvider[] = [],
        cacheProviders: TorrentCacheProvider[] = [],
    ) {
        this.metaClient = new HttpClient({
            baseURL: "https://v3-cinemeta.strem.io",
            timeout: REQUEST_TIMEOUT,
        });
        this.searchProviders = searchProviders;
        this.cacheProviders = cacheProviders;
    }

    public getName(): string {
        return "MetaSearch";
    }

    private async fetchAllTorrents(
        mediaInfo: MediaInfo,
        keywordStrategies: Array<typeof keywordByNameAndYear>,
    ): Promise<EnrichedTorrent[]> {
        const metaInfo = await this.fetchMetaInfo(mediaInfo);
        console.debug("Found metaInfo:", metaInfo);

        // Generate keywords using provided strategies
        const keywords = keywordStrategies.map((strategy) =>
            strategy.generate(metaInfo),
        );

        // Search with each search provider using all keywords
        const searchPromises = this.searchProviders.flatMap((searchProvider) =>
            keywords.map((keyword) =>
                searchProvider
                    .searchTorrents(keyword, mediaInfo)
                    .then((torrents) => ({
                        providerName: searchProvider.getName(),
                        keyword,
                        torrents,
                        success: true as const,
                    }))
                    .catch((error) => ({
                        providerName: searchProvider.getName(),
                        keyword,
                        error,
                        success: false as const,
                    })),
            ),
        );

        // Fetch from cache providers (called ONCE per request, not per keyword)
        const cachePromises = this.cacheProviders.map((cacheProvider) =>
            cacheProvider
                .getCachedTorrents(mediaInfo)
                .then((torrents) => ({
                    providerName: cacheProvider.getName(),
                    torrents,
                    success: true as const,
                }))
                .catch((error) => ({
                    providerName: cacheProvider.getName(),
                    error,
                    success: false as const,
                })),
        );

        const results = await Promise.all([
            ...searchPromises,
            ...cachePromises,
        ]);
        const allTorrents: Torrent[] = results.flatMap((result) => {
            if (result.success) {
                return result.torrents;
            }

            const keyword =
                "keyword" in result ? ` with keyword "${result.keyword}"` : "";

            console.error(
                `Failed to get torrents from ${result.providerName}${keyword} (${mediaInfo.imdbCode}, ${metaInfo.name}):`,
                result.error?.message || result.error,
            );
            if (result.error?.stack) {
                console.debug(
                    `${result.providerName} stack trace:`,
                    result.error.stack,
                );
            }
            return [];
        });

        return allTorrents
            .map((torrent) => ({
                ...torrent,
                mediaInfo,
                metadata: parseMetadata(torrent.name),
            }))
            .filter((torrent) => this.isTorrentOk(torrent, metaInfo));
    }

    public async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo, [
            keywordByNameAndYear,
            keywordByNameOnly,
        ]);
        console.debug(`Found ${torrents.length} movies from MetaSearch`);
        return torrents;
    }

    public async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo, [
            keywordByNameAndYear,
            keywordByNameOnly,
        ]);
        console.debug(
            `Found ${torrents.length} complete series torrents from MetaSearch`,
        );
        return torrents;
    }

    public async fetchSeasonPackTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo, [
            keywordBySeason,
        ]);
        console.debug(
            `Found ${torrents.length} season pack torrents from MetaSearch`,
        );
        return torrents;
    }

    public async fetchEpisodeTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.fetchAllTorrents(mediaInfo, [
            keywordByEpisode,
        ]);
        console.debug(
            `Found ${torrents.length} episode torrents from MetaSearch`,
        );
        return torrents;
    }

    private isTorrentOk(
        torrent: EnrichedTorrent,
        metaInfo: MediaMetaInfo,
    ): boolean {
        const metadata = torrent.metadata;
        if (metadata.fromYear > 0 && metadata.fromYear > metaInfo.toYear) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} due to different fromYear ${metadata.fromYear}`,
            );
            return false;
        }

        if (metadata.toYear > 0 && metadata.toYear < metaInfo.fromYear) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} due to different toYear ${metadata.toYear}`,
            );
            return false;
        }

        if (normalizeTitle(metadata.title) !== normalizeTitle(metaInfo.name)) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} due to title mismatched ${metadata.title}, ${metaInfo.name}`,
            );
            return false;
        }

        if (
            metaInfo.mediaInfo.contentType == ContentType.MOVIE &&
            metadata.fromSeason > 0
        ) {
            console.debug(
                `Excluded ${torrent.name}, ${torrent.hash} because it is a series`,
            );
            return false;
        }

        return true;
    }

    private async fetchMetaInfo(mediaInfo: MediaInfo): Promise<MediaMetaInfo> {
        const response = await this.metaClient.get(
            `/meta/${mediaInfo.contentType}/${mediaInfo.imdbCode}.json`,
        );
        const metaResponse = (await response.json()) as CinemetaResponse;

        if (!metaResponse?.meta) {
            throw new Error(
                `Invalid meta response for ${mediaInfo.imdbCode}: meta object is missing`,
            );
        }

        const rawYear: string = String(
            metaResponse.meta.releaseInfo || metaResponse.meta.year || "",
        );
        let fromYear: number;
        let toYear: number;
        if (mediaInfo.contentType == ContentType.MOVIE) {
            fromYear = parseInt(rawYear, 10);
            toYear = fromYear;
        } else {
            const rawYears = rawYear.split(/[–-]/);
            if (rawYears.length == 2) {
                fromYear = parseInt(rawYears[0], 10);
                if (rawYears[1] && rawYears[1].trim().length > 0) {
                    toYear = parseInt(rawYears[1], 10);
                } else {
                    toYear = new Date().getFullYear();
                }
            } else {
                fromYear = parseInt(rawYear, 10);
                toYear = new Date().getFullYear();
            }
        }

        return {
            name: metaResponse.meta.name || "Unknown",
            mediaInfo,
            fromYear: fromYear || 0,
            toYear: toYear || new Date().getFullYear(),
        };
    }
}
