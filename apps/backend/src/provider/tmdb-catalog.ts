import { TMDBClient } from "../client/tmdb-client";
import {
    CatalogDefinition,
    MetaPreview,
    TMDBTvShow,
    TMDBMovie,
} from "../model/catalog";
import { ContentType } from "../model/media-info";

type CatalogConfig = {
    id: string;
    type: ContentType;
    name: string;
    fetcher: (page: number) => Promise<MetaPreview[]>;
};

/**
 * TMDB catalog provider with extensible, data-driven catalog registry.
 * To add new catalogs, simply add entries to the catalogs array.
 */
export class TMDBCatalogProvider {
    private readonly tmdbClient: TMDBClient;
    private readonly catalogs: CatalogConfig[];

    constructor(tmdbClient: TMDBClient) {
        this.tmdbClient = tmdbClient;

        // Data-driven catalog registry - easy to extend
        this.catalogs = [
            {
                id: "kdrama-popular",
                type: ContentType.SERIES,
                name: "Popular K-Drama",
                fetcher: (page) => this.fetchPopularKDrama(page),
            },
            // Future catalogs can be added here:
            // {
            //     id: "kmovie-popular",
            //     type: ContentType.MOVIE,
            //     name: "Popular Korean Movies",
            //     fetcher: (page) => this.fetchPopularKMovies(page),
            // },
            // {
            //     id: "anime-popular",
            //     type: ContentType.SERIES,
            //     name: "Popular Anime",
            //     fetcher: (page) => this.fetchPopularAnime(page),
            // },
        ];
    }

    /**
     * Get catalog definitions for manifest
     */
    getCatalogDefinitions(): CatalogDefinition[] {
        return this.catalogs.map((c) => ({
            id: c.id,
            type: c.type,
            name: c.name,
            extra: [{ name: "skip", isRequired: false }], // Pagination support
        }));
    }

    /**
     * Fetch catalog items by catalog ID
     */
    async getCatalog(catalogId: string, skip: number): Promise<MetaPreview[]> {
        const catalog = this.catalogs.find((c) => c.id === catalogId);
        if (!catalog) {
            throw new Error(`Unknown catalog: ${catalogId}`);
        }

        const page = Math.floor(skip / 20) + 1; // TMDB uses 20 items per page
        return catalog.fetcher(page);
    }

    /**
     * Fetch popular K-Drama (Korean TV shows)
     * Uses discover API with Korean language filter for guaranteed results
     */
    private async fetchPopularKDrama(page: number): Promise<MetaPreview[]> {
        const data = await this.tmdbClient.discoverTv(
            {
                language: "ko",
                genre: 18, // Drama
                sortBy: "popularity.desc",
                voteCountGte: 50, // Minimum votes for quality
            },
            page,
        );

        return this.mapTvShowsToMeta(data.results);
    }

    /**
     * Map TMDB TV shows to Stremio meta format
     */
    private async mapTvShowsToMeta(
        shows: TMDBTvShow[],
    ): Promise<MetaPreview[]> {
        const metas: MetaPreview[] = [];

        for (const show of shows) {
            try {
                // Get IMDB ID from TMDB
                const externalIds = await this.tmdbClient.getTvExternalIds(
                    show.id,
                );

                if (!externalIds.imdb_id) {
                    console.warn(
                        `No IMDB ID for TMDB ${show.id}: ${show.name}`,
                    );
                    continue;
                }

                metas.push({
                    id: externalIds.imdb_id,
                    type: ContentType.SERIES,
                    name: show.name,
                    poster: show.poster_path
                        ? `https://image.tmdb.org/t/p/w500${show.poster_path}`
                        : undefined,
                    background: show.backdrop_path
                        ? `https://image.tmdb.org/t/p/w1280${show.backdrop_path}`
                        : undefined,
                    description: show.overview,
                    releaseInfo: show.first_air_date?.split("-")[0], // Year only
                    imdbRating: show.vote_average?.toFixed(1),
                });
            } catch (error) {
                console.error(`Error mapping show ${show.id}:`, error);
            }
        }

        return metas;
    }

    /**
     * Map TMDB movies to Stremio meta format
     */
    private async mapMoviesToMeta(movies: TMDBMovie[]): Promise<MetaPreview[]> {
        const metas: MetaPreview[] = [];

        for (const movie of movies) {
            try {
                const externalIds = await this.tmdbClient.getMovieExternalIds(
                    movie.id,
                );

                if (!externalIds.imdb_id) {
                    console.warn(
                        `No IMDB ID for TMDB ${movie.id}: ${movie.title}`,
                    );
                    continue;
                }

                metas.push({
                    id: externalIds.imdb_id,
                    type: ContentType.MOVIE,
                    name: movie.title,
                    poster: movie.poster_path
                        ? `https://image.tmdb.org/t/p/w500${movie.poster_path}`
                        : undefined,
                    background: movie.backdrop_path
                        ? `https://image.tmdb.org/t/p/w1280${movie.backdrop_path}`
                        : undefined,
                    description: movie.overview,
                    releaseInfo: movie.release_date?.split("-")[0],
                    imdbRating: movie.vote_average?.toFixed(1),
                });
            } catch (error) {
                console.error(`Error mapping movie ${movie.id}:`, error);
            }
        }

        return metas;
    }

    // Example fetchers for future catalogs (commented out for now):

    // private async fetchPopularKMovies(page: number): Promise<MetaPreview[]> {
    //     const data = await this.tmdbClient.discoverMovies({
    //         language: "ko",
    //         country: "KR",
    //         sortBy: "popularity.desc",
    //         voteCountGte: 50,
    //     }, page);
    //     return this.mapMoviesToMeta(data.results);
    // }

    // private async fetchPopularAnime(page: number): Promise<MetaPreview[]> {
    //     const data = await this.tmdbClient.discoverTv({
    //         language: "ja",
    //         genre: 16, // Animation
    //         sortBy: "popularity.desc",
    //         voteCountGte: 100,
    //     }, page);
    //     return this.mapTvShowsToMeta(data.results);
    // }
}
