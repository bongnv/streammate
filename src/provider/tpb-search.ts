import { ContentType, MediaInfo } from "../model/media-info";
import { Torrent } from "../model/enriched-torrent";
import { TorrentSearchProvider } from "./types";
import { safeParseInt } from "../common/utils";
import { TPBClient } from "../client/tpb-client";

const TV_CATEGORIES = [200, 205, 208, 212, 299];
const MOVIE_CATEGORIES = [200, 201, 203, 207, 211, 299];

export class TPBSearch implements TorrentSearchProvider {
    private readonly tpbClient: TPBClient;

    constructor(tpbClient: TPBClient) {
        this.tpbClient = tpbClient;
    }

    public getName(): string {
        return "TPBSearch";
    }

    public async searchTorrents(
        keyword: string,
        mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const categories =
            mediaInfo.contentType === ContentType.MOVIE
                ? MOVIE_CATEGORIES
                : TV_CATEGORIES;
        const response = await this.tpbClient.get(
            `/q.php?q=${keyword}&cat=${categories}&orderBy=seeds&sortBy=desc`,
        );

        const data = (await response.json()) as Array<{
            info_hash: string;
            name: string;
            seeders: string;
            size: string;
        }>;

        const torrents: Torrent[] = (data || []).map(
            ({
                info_hash: hash,
                name,
                seeders,
                size,
            }: {
                info_hash: string;
                name: string;
                seeders: string;
                size: string;
            }) => ({
                hash: hash.toLowerCase(),
                name,
                seeds: safeParseInt(seeders),
                size: safeParseInt(size),
            }),
        );

        console.debug(`Found ${torrents.length} from TPB`);
        return torrents;
    }
}
