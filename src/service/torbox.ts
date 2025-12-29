import axios, { AxiosInstance } from "axios";
import {
    CACHE_CHECK_BATCH_SIZE,
    FILE_SIZE_MAX,
    FILE_SIZE_MIN,
    MY_TORRENTS_CACHE_DURATION,
    TORBOX_REQUEST_TIMEOUT,
} from "../common/constants";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { CachedFile, StreamInfo } from "../model/stream";
import { parseMetadata } from "./torrent-parser";
import { DebridService } from "./types";
import { TorrentDownloadingError } from "../common/error";
import { TorrentSearchProvider } from "../provider/types";
import { MediaInfo } from "../model/media-info";

const MEDIA_CONTAINERS: string[] = ["mkv", "mk3d", "mp4", "m4v", "mov", "avi"];
const EPISODE_PATTERNS: RegExp[] = [
    /(?:\b|_)S(\d{2})E(\d{2})(?:\b|_)/i,
    /\b(\d{1,2})[-x](\d{1,2})\b/i,
    /\bSeason\s+(\d{1,2})\s+Episode\s+(\d{1,2})\b/i,
];

type TorBoxTorrent = {
    id: number;
    hash: string;
    name: string;
    size: number;
    download_state: string;
    download_finished: boolean;
    download_present: boolean;
    files: CachedFile[];
};

export class TorBoxService implements DebridService, TorrentSearchProvider {
    private readonly torBoxClient: AxiosInstance;
    private readonly apiToken: string;

    private cachedTorrents: TorBoxTorrent[] = [];
    private lastCachedAt: Date | undefined;
    private cachedTorrentsPromise: Promise<TorBoxTorrent[]> | undefined;

    constructor(apiToken: string) {
        this.apiToken = apiToken;
        this.torBoxClient = axios.create({
            baseURL: "https://api.torbox.app/v1/api",
            timeout: TORBOX_REQUEST_TIMEOUT,
            headers: {
                Authorization: `Bearer ${apiToken}`,
            },
            paramsSerializer: {
                indexes: null, // no brackets at all
            },
        });
    }

    public getName(): string {
        return "TorBox (list)";
    }

    public async searchTorrents(
        _keyword: string,
        _mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const torrents: Torrent[] = (await this.getCachedTorrents()).map(
            (torrent) => ({
                hash: torrent.hash.toLowerCase(),
                size: torrent.size,
                seeds: 1,
                name: torrent.name,
            }),
        );
        console.debug(`Got ${torrents.length} from TorBox list`);

        return torrents;
    }

    public async buildDownloadLink({
        hash,
        season,
        episode,
    }: {
        hash: string;
        season: number;
        episode: number;
    }): Promise<string> {
        const existingTorrent =
            (await this.getExistingTorrent(hash)) ||
            (await this.addNewTorrent(hash));
        return await this.generateDownloadLink({
            torrent: existingTorrent,
            season,
            episode,
        });
    }

    public async buildStreams(
        torrents: EnrichedTorrent[],
    ): Promise<StreamInfo[]> {
        const cachedFiles = await this.getCachedFiles(torrents);
        console.debug(`Found ${cachedFiles.size} cached torrents`);
        const streams: StreamInfo[] = [];
        for (const torrent of torrents) {
            const stream = await this.buildStream(
                torrent,
                cachedFiles.get(torrent.hash) || [],
            );

            if (stream) {
                streams.push(stream);
            }
        }
        return streams;
    }

    private async getCachedTorrents(): Promise<TorBoxTorrent[]> {
        if (
            !this.lastCachedAt ||
            this.lastCachedAt <
                new Date(new Date().getTime() - MY_TORRENTS_CACHE_DURATION)
        ) {
            if (!this.cachedTorrentsPromise) {
                console.debug("Cached is expired or empty, fetch my torrents.");
                this.cachedTorrentsPromise = this.getMyTorrents();
            }

            try {
                this.cachedTorrents = await this.cachedTorrentsPromise;
                this.lastCachedAt = new Date();
            } finally {
                this.cachedTorrentsPromise = undefined;
            }
        }

        return this.cachedTorrents;
    }

    private async getMyTorrents(): Promise<TorBoxTorrent[]> {
        const torrents: TorBoxTorrent[] = [];
        const limit = 200;
        let offset = 0;
        while (true) {
            const response = await this.torBoxClient.get("/torrents/mylist", {
                params: {
                    limit,
                    bypass_cache: true,
                    offset,
                },
            });
            if (!response.data.success) {
                console.info("Unable to fetch torrents:", response.data);
                throw new Error("Unexpected response from TorBox");
            }

            for (const torrent of response.data.data as TorBoxTorrent[]) {
                if (torrent.download_finished && !torrent.download_present) {
                    console.info(
                        `Got invalid torrent ${torrent.hash}, deleting it.`,
                    );
                    this.deleteTorrent(torrent);
                } else {
                    torrents.push(torrent);
                }
            }

            if (response.data.data.length < limit) {
                break;
            }
            offset += limit;
        }

        return torrents;
    }

    private async getExistingTorrent(
        hash: string,
    ): Promise<TorBoxTorrent | undefined> {
        const torrents = await this.getCachedTorrents();

        for (const torrent of torrents) {
            if (torrent.hash.toLowerCase() == hash) {
                if (!torrent.download_finished) {
                    console.debug(
                        `Found torrent which is downloading, so try to get a fresh update.`,
                    );
                    const refreshedTorrent = await this.getTorrentInfo(
                        torrent.id,
                    );
                    if (refreshedTorrent.download_finished) {
                        this.invalidateCachedTorrents();
                    }
                    return refreshedTorrent;
                }

                return torrent;
            }
        }

        return undefined;
    }

    private invalidateCachedTorrents() {
        console.debug(`Invalid cache of torrents.`);
        this.lastCachedAt = undefined;
    }

    private async deleteTorrent(torrent: TorBoxTorrent): Promise<void> {
        try {
            console.debug(
                `Delete ${torrent.id}, ${torrent.hash} because it's inactive`,
            );
            const response = await this.torBoxClient.post(
                "/torrents/controltorrent",
                {
                    torrent_id: torrent.id,
                    operation: "delete",
                },
            );

            if (!response.data.success) {
                console.info(
                    `Unable to delete torrent ${torrent.id}:`,
                    response.data,
                );
            }
        } catch (err) {
            console.info(
                `Unable to delete file ${torrent.id}, ${torrent.hash}`,
                err,
            );
        }
    }

    private async addNewTorrent(hash: string): Promise<TorBoxTorrent> {
        this.invalidateCachedTorrents();
        const response = await this.torBoxClient.postForm(
            "/torrents/createtorrent",
            {
                magnet: `magnet:?xt=urn:btih:${hash}`,
                allow_zip: "false",
                seed: "3",
            },
        );

        if (!response.data.success) {
            console.info(`Failed to add torrent ${hash}:`, response.data);
            throw new Error("Failed to add torrent");
        }

        return await this.getTorrentInfo(response.data.data.torrent_id);
    }

    private async getTorrentInfo(torrentId: number): Promise<TorBoxTorrent> {
        const response = await this.torBoxClient.get("/torrents/mylist", {
            params: {
                bypass_cache: true,
                id: torrentId,
            },
        });

        if (!response.data.success) {
            console.info(
                `Failed to fetch torrent for ${torrentId}`,
                response.data,
            );
            throw new Error("Failed to fetch torrent info");
        }

        return response.data.data;
    }

    private async generateDownloadLink({
        torrent,
        season,
        episode,
    }: {
        torrent: TorBoxTorrent;
        season: number;
        episode: number;
    }): Promise<string> {
        if (!torrent.download_finished) {
            console.debug(
                `Torrent ${torrent.hash} is still in ${torrent.download_state}`,
            );
            throw new TorrentDownloadingError();
        }

        if (!torrent.download_present) {
            console.info(
                `Torrent ${torrent.hash} is not available for downloading`,
            );
            await this.deleteTorrent(torrent);
            this.invalidateCachedTorrents();
            throw new Error("Torrent isn't ready for downloading");
        }

        const cachedFile = this.findCachedMediaFile({
            cachedFiles: torrent.files,
            season,
            episode,
        });
        if (!cachedFile) {
            console.info(`Torrent ${torrent.hash} has no file for downloading`);
            throw new Error("Torrent has no file for streaming");
        }

        const response = await this.torBoxClient.get("/torrents/requestdl", {
            params: {
                zip_link: false,
                torrent_file: false,
                torrent_id: torrent.id,
                file_id: cachedFile.id,
                token: this.apiToken,
            },
        });
        if (!response.data.success) {
            console.info(
                `Unable to generate download link for ${torrent.hash}, ${torrent.id}, ${cachedFile.id}.`,
            );
            throw new Error("Unable to generate download link.");
        }

        return response.data.data;
    }

    private async getCachedFiles(
        torrents: EnrichedTorrent[],
    ): Promise<Map<string, CachedFile[]>> {
        const hashes = torrents.map((torrent) => torrent.hash);
        console.debug(`Fetching cached files for ${hashes}`);
        const chunks: string[][] = [];
        for (let i = 0; i < hashes.length; i += CACHE_CHECK_BATCH_SIZE) {
            chunks.push(hashes.slice(i, i + CACHE_CHECK_BATCH_SIZE));
        }

        const cachedFiles = new Map<string, CachedFile[]>();
        const allCheckResults = await Promise.allSettled(
            chunks.map((chunk) => this.checkCachedFiles(chunk)),
        );
        allCheckResults
            .map((result) => {
                if (result.status === "fulfilled") {
                    return result.value;
                }

                console.warn(
                    "failure when checking cached files",
                    result.reason,
                );
                return new Map<string, CachedFile[]>();
            })
            .map((cachedMap) => {
                cachedMap.forEach((files, hash) => {
                    cachedFiles.set(hash, files);
                });
            });

        return cachedFiles;
    }

    private async checkCachedFiles(
        hashes: string[],
    ): Promise<Map<string, CachedFile[]>> {
        const response = await this.torBoxClient.get("/torrents/checkcached", {
            params: {
                format: "list",
                list_files: true,
                hash: hashes,
            },
        });

        const cachedFiles = new Map<string, CachedFile[]>();
        for (const item of response.data.data) {
            cachedFiles.set(item.hash.toLowerCase(), item.files);
        }
        return cachedFiles;
    }

    private async buildStream(
        torrent: EnrichedTorrent,
        cachedFiles: CachedFile[],
    ): Promise<StreamInfo | undefined> {
        if (cachedFiles.length == 0) {
            return {
                ...torrent,
                isDownloaded: false,
            };
        }

        const { season, episode } = torrent.mediaInfo;
        const cachedFile = this.findCachedMediaFile({
            cachedFiles,
            season,
            episode,
        });
        if (!cachedFile) {
            console.debug(
                `Couldn't find the cached media file for ${torrent.hash}, ${torrent.name}`,
            );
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
                source: Math.max(metadata.source, oldMetadata.source),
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
            isDownloaded: await this.isDownloaded(torrent.hash),
        };
    }

    private async isDownloaded(hash: string): Promise<boolean> {
        const torrents = await this.getCachedTorrents();
        for (const torrent of torrents) {
            if (torrent.hash == hash) {
                console.debug(`${hash} is downloaded`);
                return true;
            }
        }

        console.debug(`${hash} is not downloaded`);
        return false;
    }

    private findCachedMediaFile({
        cachedFiles,
        season,
        episode,
    }: {
        cachedFiles: CachedFile[];
        season: number;
        episode: number;
    }): CachedFile | undefined {
        if (season == 0 && episode == 0) {
            return this.findTheLargestMediaFile(cachedFiles);
        } else {
            return this.findTheBestEpisodeFile({
                cachedFiles,
                season,
                episode,
            });
        }
    }

    private findTheLargestMediaFile(
        cachedFiles: CachedFile[],
    ): CachedFile | undefined {
        let bestFile: CachedFile | undefined = undefined;
        for (const cachedFile of cachedFiles) {
            if (!this.isMediaFile(cachedFile.name)) {
                continue;
            }

            if (!bestFile || bestFile.size < cachedFile.size) {
                bestFile = cachedFile;
            }
        }

        return bestFile;
    }

    private isMediaFile(filename: string): boolean {
        return MEDIA_CONTAINERS.some((extension) =>
            filename.toLowerCase().endsWith(extension),
        );
    }

    private findTheBestEpisodeFile({
        cachedFiles,
        season,
        episode,
    }: {
        cachedFiles: CachedFile[];
        episode: number;
        season: number;
    }): CachedFile | undefined {
        let bestFile: CachedFile | undefined = undefined;
        let isAmbiguous = true;
        const ambiguousFiles = [];
        for (const cachedFile of cachedFiles) {
            if (!this.isMediaFile(cachedFile.name)) {
                continue;
            }

            const matches = this.getEpisodeMatch(cachedFile.name);
            if (matches) {
                isAmbiguous = false;
                if (
                    parseInt(matches[1]) == season &&
                    parseInt(matches[2]) == episode &&
                    (!bestFile || bestFile.size < cachedFile.size)
                ) {
                    bestFile = cachedFile;
                }
            } else {
                ambiguousFiles.push(cachedFile);
            }
        }

        if (isAmbiguous && !bestFile) {
            const longEpisode = String(episode).padStart(2, "0");
            const longSeason = String(season).padStart(2, "0");
            const ambiguousRegexes = [
                `(\\b|\\w+)(${season}|${longSeason})\\b.*(\\b|\\w+)(${longEpisode}|${episode})\\b`,
                `\\b(${season}|${longSeason})${longEpisode}\\b`,
                `\\bE?(${longEpisode}|${episode})\\b`,
            ].map((str) => new RegExp(str, "i"));

            for (const regex of ambiguousRegexes) {
                bestFile = this.findBestMatchedEpisode(cachedFiles, regex);
                if (bestFile) {
                    return bestFile;
                }
            }
        }

        return bestFile;
    }

    private findBestMatchedEpisode(
        cachedFiles: CachedFile[],
        regex: RegExp,
    ): CachedFile | undefined {
        let bestFile: CachedFile | undefined = undefined;
        for (const cachedFile of cachedFiles) {
            if (
                cachedFile.name.match(regex) &&
                (!bestFile || bestFile.size < cachedFile.size)
            ) {
                bestFile = cachedFile;
            }
        }
        return bestFile;
    }

    private getEpisodeMatch(filename: string): RegExpMatchArray | undefined {
        for (const regex of EPISODE_PATTERNS) {
            const matches = filename.match(regex);
            if (matches) {
                return matches;
            }
        }

        return undefined;
    }
}
