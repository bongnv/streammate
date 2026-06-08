import { formatFileSize, parseBytes, parseImdbId } from "../common/utils";
import { IndexedTorrent } from "../model/indexed-torrent";
import { IndexedTorrentRepository } from "./repository";

export type TorrentModel = {
    hash: string;
    name: string;
    size: string;
    seeds: string;
    imdbCode: string;
};

export class AdminService {
    private readonly torrentRepository: IndexedTorrentRepository;

    constructor(torrentRepository: IndexedTorrentRepository) {
        this.torrentRepository = torrentRepository;
    }

    public async getTorrent(hash: string): Promise<TorrentModel> {
        const torrent = await this.torrentRepository.findByHash(hash);
        return {
            ...mapToTorrentModel(torrent),
            hash: hash.toLowerCase(),
        };
    }

    public async listTorrents(imdbCode: string): Promise<TorrentModel[]> {
        const imdbId = parseImdbId(imdbCode);
        const torrents = await this.torrentRepository.findByImdbId(imdbId);
        return torrents
            .sort((a, b) => b.seeders - a.seeders)
            .map(mapToTorrentModel);
    }

    public async updateTorrent({
        hash,
        name,
        size,
        seeds,
        imdbCode,
    }: {
        hash: string;
        name: string;
        size: string;
        seeds: string;
        imdbCode: string;
    }): Promise<void> {
        const indexedTorrent: IndexedTorrent = {
            _id: hash,
            name: name,
            size: parseBytes(size),
            seeders: parseInt(seeds),
            imdbId: parseImdbId(imdbCode),
            updatedAt: new Date(),
        };
        await this.torrentRepository.upsert(indexedTorrent);
    }
}

function mapToTorrentModel(torrent: IndexedTorrent | null): TorrentModel {
    return {
        hash: torrent?._id || "",
        name: torrent?.name || "",
        size: formatFileSize(torrent?.size || 0),
        seeds: `${torrent?.seeders || 0}`,
        imdbCode: torrent?.imdbId
            ? "tt" + `${torrent.imdbId}`.padStart(7, "0")
            : "",
    };
}
