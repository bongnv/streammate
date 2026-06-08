import { TMDBCatalogProvider } from "../provider/tmdb-catalog";
import { CatalogDefinition, MetaPreview } from "../model/catalog";
import { ContentType } from "../model/media-info";

type CachedCatalog = {
    items: MetaPreview[];
    timestamp: number;
    ttl: number;
};

/**
 * Catalog service with caching and orchestration logic.
 * Handles fetching catalogs from providers and caching results.
 */
export class CatalogService {
    private readonly tmdbProvider: TMDBCatalogProvider;
    private readonly cache: Map<string, CachedCatalog>;

    constructor(tmdbProvider: TMDBCatalogProvider) {
        this.tmdbProvider = tmdbProvider;
        this.cache = new Map();
    }

    /**
     * Get all catalog definitions for the manifest
     */
    getAllCatalogs(): CatalogDefinition[] {
        return this.tmdbProvider.getCatalogDefinitions();
    }

    /**
     * Get catalog items with caching (6 hour TTL)
     */
    async getCatalog(
        type: ContentType,
        catalogId: string,
        skip = 0,
    ): Promise<MetaPreview[]> {
        const cacheKey = `${type}:${catalogId}:${skip}`;

        // Check cache
        const cached = this.cache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < cached.ttl) {
            console.debug(`Cache hit for catalog ${cacheKey}`);
            return cached.items;
        }

        // Fetch from provider
        console.debug(`Fetching catalog ${cacheKey} from TMDB`);
        const items = await this.tmdbProvider.getCatalog(catalogId, skip);

        // Cache results (6 hours)
        this.cache.set(cacheKey, {
            items,
            timestamp: Date.now(),
            ttl: 6 * 60 * 60 * 1000,
        });

        return items;
    }
}
