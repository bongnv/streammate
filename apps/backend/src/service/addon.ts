import { Manifest } from "../model/manifest";
import { ContentType, MediaInfo } from "../model/media-info";
import { IndexService } from "./index-service";
import { compareStream, filterTorrents, isMetadataOk } from "./torrent-filter";
import { DebridService, GetStreamsResponse } from "./types";
import { toGetStreamsResponse } from "./mapper";
import { CatalogService } from "./catalog-service";
import { MetaPreview } from "../model/catalog";

export class AddonService {
    private readonly indexService: IndexService;
    private readonly debridService: DebridService;
    private readonly catalogService: CatalogService;

    constructor({
        indexService,
        debridService,
        catalogService,
    }: {
        indexService: IndexService;
        debridService: DebridService;
        catalogService: CatalogService;
    }) {
        this.indexService = indexService;
        this.debridService = debridService;
        this.catalogService = catalogService;
    }

    public getManifest(): Manifest {
        return {
            id: "stremio.addon.streammate",
            name: "Stream Mate",
            description: "An addon for streaming movies and shows in Stremio",
            version: "1.0.0",
            idPrefixes: ["tt"],
            behaviorHints: {
                configurable: false,
                configurationRequired: false,
            },
            catalogs: this.catalogService.getAllCatalogs(),
            types: [ContentType.MOVIE, ContentType.SERIES],
            resources: [
                {
                    name: "stream",
                    types: [ContentType.MOVIE, ContentType.SERIES],
                    idPrefixes: ["tt"],
                },
                {
                    name: "catalog",
                    types: [ContentType.MOVIE, ContentType.SERIES],
                    idPrefixes: [],
                },
            ],
        };
    }

    public async getStreams(
        appBaseUrl: string,
        mediaInfo: MediaInfo,
    ): Promise<GetStreamsResponse> {
        console.debug("mediaInfo: ", mediaInfo);
        const { candidates, isDataFresh } =
            await this.indexService.getCandidates(mediaInfo);

        const filteredCandidates = filterTorrents(candidates);
        console.debug(`Got ${filteredCandidates.length} candidates`);
        const streams = (
            await this.debridService.buildStreams(filteredCandidates)
        )
            .filter((stream) => isMetadataOk(stream))
            .sort(compareStream);

        // Only cache if there are results AND data is fresh
        const shouldCache = streams.length > 0 && isDataFresh;
        return toGetStreamsResponse(appBaseUrl, streams, shouldCache);
    }

    public async getDownloadLink({
        hash,
        season,
        episode,
    }: {
        hash: string;
        season: number;
        episode: number;
    }): Promise<string> {
        return this.debridService.buildDownloadLink({ hash, season, episode });
    }

    public async getCatalog(
        type: ContentType,
        catalogId: string,
        skip: number,
    ): Promise<MetaPreview[]> {
        return this.catalogService.getCatalog(type, catalogId, skip);
    }
}
