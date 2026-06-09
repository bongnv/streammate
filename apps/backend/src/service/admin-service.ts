import { AppError } from "../common/error";
import { ARCHIVED_IMDB_ID } from "../common/constants";
import { parseImdbId } from "../common/utils";
import { IndexedTorrent } from "../model/indexed-torrent";
import { CacheTorrentResult, DebridCacheService } from "./types";
import { IndexedTorrentRepository } from "./repository";

export type TorrentDto = {
    hash: string;
    name: string;
    size: number;
    seeders: number;
    imdbCode: string;
    archived: boolean;
    updatedAt?: string;
    lastCachedAt?: string;
};

export class AdminService {
    private readonly torrentRepository: IndexedTorrentRepository;

    constructor(
        torrentRepository: IndexedTorrentRepository,
        private readonly debridCacheService?: DebridCacheService,
    ) {
        this.torrentRepository = torrentRepository;
    }

    public async getTorrent(hash: string): Promise<TorrentDto> {
        const normalizedHash = validateHash(hash);
        const torrent = await this.torrentRepository.findByHash(normalizedHash);
        if (!torrent) {
            throw new AppError(404, "Torrent not found");
        }

        return mapToTorrentDto(torrent);
    }

    public async listTorrents(imdbCode: string): Promise<TorrentDto[]> {
        const imdbId = parseAdminImdbId(imdbCode);
        const torrents = await this.torrentRepository.findByImdbId(imdbId);
        return torrents
            .sort((a, b) => b.seeders - a.seeders)
            .map(mapToTorrentDto);
    }

    public async createTorrent(input: unknown): Promise<TorrentDto> {
        const torrent = mapToIndexedTorrent(parseTorrentInput(input));
        await this.torrentRepository.upsert(torrent);
        return mapToTorrentDto(torrent);
    }

    public async archiveTorrent(hash: string): Promise<TorrentDto> {
        const normalizedHash = validateHash(hash);
        const existingTorrent =
            await this.torrentRepository.findByHash(normalizedHash);
        if (!existingTorrent) {
            throw new AppError(404, "Torrent not found");
        }

        const torrent: IndexedTorrent = {
            ...existingTorrent,
            imdbId: ARCHIVED_IMDB_ID,
            updatedAt: new Date(),
        };
        await this.torrentRepository.upsert(torrent);
        return mapToTorrentDto(torrent);
    }

    public async cacheTorrent(hash: string): Promise<CacheTorrentResult> {
        const normalizedHash = validateHash(hash);
        if (!this.debridCacheService) {
            throw new AppError(503, "Debrid cache service is not configured");
        }

        return await this.debridCacheService.cacheTorrent(normalizedHash);
    }

    public async updateTorrent(
        hash: string,
        input: unknown,
    ): Promise<TorrentDto> {
        const normalizedHash = validateHash(hash);
        const existingTorrent =
            await this.torrentRepository.findByHash(normalizedHash);
        if (!existingTorrent) {
            throw new AppError(404, "Torrent not found");
        }

        const torrent = mapToIndexedTorrent(
            parseTorrentInput(input, normalizedHash),
        );
        await this.torrentRepository.upsert(torrent);
        return mapToTorrentDto(torrent);
    }
}

function parseTorrentInput(
    input: unknown,
    hashFromPath?: string,
): {
    hash: string;
    name: string;
    size: number;
    seeders: number;
    imdbId: number;
} {
    const payload = requireObject(input);
    const hash = hashFromPath || validateHash(payload["hash"]);
    const bodyHash = payload["hash"];
    if (hashFromPath && bodyHash !== undefined) {
        const normalizedBodyHash = validateHash(bodyHash);
        if (normalizedBodyHash !== hashFromPath) {
            throw new AppError(400, "Hash in body does not match route hash");
        }
    }

    return {
        hash,
        name: validateName(payload["name"]),
        size: validateSize(payload["size"]),
        seeders: validateSeeders(payload["seeders"]),
        imdbId: parseAdminImdbId(payload["imdbCode"]),
    };
}

function requireObject(input: unknown): Record<string, unknown> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
        throw new AppError(400, "Invalid torrent payload");
    }

    return input as Record<string, unknown>;
}

function validateHash(hash: unknown): string {
    if (typeof hash !== "string" || !/^[a-fA-F0-9]{40}$/.test(hash.trim())) {
        throw new AppError(400, "Invalid torrent hash");
    }

    return hash.trim().toLowerCase();
}

function validateName(name: unknown): string {
    if (typeof name !== "string" || name.trim().length === 0) {
        throw new AppError(400, "Invalid torrent name");
    }

    return name.trim();
}

function validateSize(size: unknown): number {
    if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
        throw new AppError(400, "Invalid torrent size");
    }

    return size;
}

function validateSeeders(seeders: unknown): number {
    if (
        typeof seeders !== "number" ||
        !Number.isInteger(seeders) ||
        seeders < 0
    ) {
        throw new AppError(400, "Invalid torrent seeders");
    }

    return seeders;
}

function parseAdminImdbId(imdbCode: unknown): number {
    if (typeof imdbCode !== "string") {
        throw new AppError(400, "Invalid IMDb code");
    }

    const normalizedImdbCode = imdbCode.trim();
    if (normalizedImdbCode === `${ARCHIVED_IMDB_ID}`) {
        return ARCHIVED_IMDB_ID;
    }

    if (!/^tt\d+$/.test(normalizedImdbCode)) {
        throw new AppError(400, "Invalid IMDb code");
    }

    return parseImdbId(normalizedImdbCode);
}

function mapToIndexedTorrent(input: {
    hash: string;
    name: string;
    size: number;
    seeders: number;
    imdbId: number;
}): IndexedTorrent {
    return {
        _id: input.hash,
        name: input.name,
        size: input.size,
        seeders: input.seeders,
        imdbId: input.imdbId,
        updatedAt: new Date(),
    };
}

function mapToTorrentDto(torrent: IndexedTorrent): TorrentDto {
    return {
        hash: torrent._id,
        name: torrent.name,
        size: torrent.size,
        seeders: torrent.seeders,
        imdbCode: formatImdbCode(torrent.imdbId),
        archived: torrent.imdbId === ARCHIVED_IMDB_ID,
        updatedAt: torrent.updatedAt.toISOString(),
        ...(torrent.lastCachedAt
            ? { lastCachedAt: torrent.lastCachedAt.toISOString() }
            : {}),
    };
}

function formatImdbCode(imdbId: number): string {
    if (imdbId === ARCHIVED_IMDB_ID) {
        return `${ARCHIVED_IMDB_ID}`;
    }

    return "tt" + `${imdbId}`.padStart(7, "0");
}
