import axios, { AxiosInstance } from "axios";
import {
    CACHE_CHECK_BATCH_SIZE,
    FILE_SIZE_MAX,
    FILE_SIZE_MIN,
} from "../common/constants";
import { EnrichedTorrent } from "../model/enriched-torrent";
import { ContentType, MediaInfo } from "../model/media-info";
import { CachedFile, StreamInfo } from "../model/stream";
import { parseMetadata } from "./torrent-parser";
import { DebridService } from "./types";

const MEDIA_CONTAINERS: string[] = ["mkv", "mk3d", "mp4", "m4v", "mov", "avi"];
const EPISODE_PATTERNS: RegExp[] = [
    /(?:\b|_)S(\d{2})E(\d{2})(?:\b|_)/i,
    /\b(\d{1,2})[-x](\d{1,2})\b/i,
    /\bSeason\s+(\d{1,2})\s+Episode\s+(\d{1,2})\b/i,
];

export class TorBoxService implements DebridService {
    private readonly torBoxClient: AxiosInstance;

    constructor(apiToken: string) {
        this.torBoxClient = axios.create({
            baseURL: "https://api.torbox.app/v1/api",
            timeout: 5000,
            headers: {
                Authorization: `Bearer ${apiToken}`,
            },
            paramsSerializer: {
                indexes: null, // no brackets at all
            },
        });
    }

    public async buildStreams(
        torrents: EnrichedTorrent[],
    ): Promise<StreamInfo[]> {
        const cachedFiles = await this.getCachedFiles(torrents);
        console.debug(`Found ${cachedFiles.size} cached torrents`);
        return torrents
            .map((torrent) =>
                this.buildStream(torrent, cachedFiles.get(torrent.hash) || []),
            )
            .filter((torrent) => !!torrent);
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
        const cachedFile = this.findCachedMediaFile(cachedFiles, mediaInfo);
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

    private findCachedMediaFile(
        cachedFiles: CachedFile[],
        mediaInfo: MediaInfo,
    ): CachedFile | undefined {
        if (mediaInfo.contentType == ContentType.MOVIE) {
            return this.findTheLargestMediaFile(cachedFiles);
        } else {
            return this.findTheBestEpisodeFile({
                cachedFiles,
                season: mediaInfo.season,
                episode: mediaInfo.episode,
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
