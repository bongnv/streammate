import { formatFileSize, parseBytes, parseImdbId } from "../common/utils";
import { IndexedTorrent } from "../model/indexed-torrent";
import { IndexService } from "./index-service";

export type TorrentModel = {
    hash: string;
    name: string;
    size: string;
    seeds: string;
    imdbCode: string;
};

export class AdminService {
    private readonly indexService: IndexService;

    constructor(indexService: IndexService) {
        this.indexService = indexService;
    }

    public async getTorrent(hash: string): Promise<TorrentModel> {
        const torrent = await this.indexService.getIndexedTorrent(hash);
        return {
            ...mapToTorrentModel(torrent),
            hash: hash.toLowerCase(),
        };
    }

    public async listTorrents(imdbCode: string): Promise<TorrentModel[]> {
        const imdbId = parseImdbId(imdbCode);
        const torrents = await this.indexService.getIndexedTorrents(imdbId);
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
        await this.indexService.indexTorrent(indexedTorrent);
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
