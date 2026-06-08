import { HttpClient } from "../common/http-client";
import {
    TMDBTvShow,
    TMDBMovie,
    TMDBExternalIds,
    DiscoverParams,
} from "../model/catalog";

export class TMDBClient {
    private readonly httpClient: HttpClient;
    private readonly apiKey: string;

    constructor(apiKey: string) {
        if (!apiKey) {
            throw new Error(
                "TMDB_API_KEY is required. Get one at https://www.themoviedb.org/settings/api",
            );
        }

        this.apiKey = apiKey;
        this.httpClient = new HttpClient({
            baseURL: "https://api.themoviedb.org/3",
            timeout: 10000,
        });
    }

    async getTrendingTv(
        timeWindow: "day" | "week" = "week",
        page = 1,
    ): Promise<{ results: TMDBTvShow[] }> {
        const response = await this.httpClient.get(
            `/trending/tv/${timeWindow}`,
            {
                params: {
                    api_key: this.apiKey,
                    page,
                },
            },
        );
        return (await response.json()) as { results: TMDBTvShow[] };
    }

    async getTrendingMovies(
        timeWindow: "day" | "week" = "week",
        page = 1,
    ): Promise<{ results: TMDBMovie[] }> {
        const response = await this.httpClient.get(
            `/trending/movie/${timeWindow}`,
            {
                params: {
                    api_key: this.apiKey,
                    page,
                },
            },
        );
        return (await response.json()) as { results: TMDBMovie[] };
    }

    async discoverTv(
        params: DiscoverParams,
        page = 1,
    ): Promise<{ results: TMDBTvShow[] }> {
        const queryParams: Record<string, string | number | boolean> = {
            api_key: this.apiKey,
            page,
            sort_by: params.sortBy || "popularity.desc",
            "vote_count.gte": params.voteCountGte || 10,
        };

        if (params.language)
            queryParams.with_original_language = params.language;
        if (params.country) queryParams.with_origin_country = params.country;
        if (params.genre) queryParams.with_genres = params.genre;
        if (params.firstAirDateGte)
            queryParams["first_air_date.gte"] = params.firstAirDateGte;

        const response = await this.httpClient.get("/discover/tv", {
            params: queryParams,
        });
        return (await response.json()) as { results: TMDBTvShow[] };
    }

    async discoverMovies(
        params: DiscoverParams,
        page = 1,
    ): Promise<{ results: TMDBMovie[] }> {
        const queryParams: Record<string, string | number | boolean> = {
            api_key: this.apiKey,
            page,
            sort_by: params.sortBy || "popularity.desc",
            "vote_count.gte": params.voteCountGte || 10,
        };

        if (params.language)
            queryParams.with_original_language = params.language;
        if (params.country) queryParams.with_origin_country = params.country;
        if (params.genre) queryParams.with_genres = params.genre;
        if (params.firstAirDateGte)
            queryParams["release_date.gte"] = params.firstAirDateGte;

        const response = await this.httpClient.get("/discover/movie", {
            params: queryParams,
        });
        return (await response.json()) as { results: TMDBMovie[] };
    }

    async getTvExternalIds(tmdbId: number): Promise<TMDBExternalIds> {
        const response = await this.httpClient.get(
            `/tv/${tmdbId}/external_ids`,
            {
                params: { api_key: this.apiKey },
            },
        );
        return (await response.json()) as TMDBExternalIds;
    }

    async getMovieExternalIds(tmdbId: number): Promise<TMDBExternalIds> {
        const response = await this.httpClient.get(
            `/movie/${tmdbId}/external_ids`,
            {
                params: { api_key: this.apiKey },
            },
        );
        return (await response.json()) as TMDBExternalIds;
    }
}
