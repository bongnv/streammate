import { HttpClient } from "../common/http-client";

export type TMDBExternalIds = {
    imdb_id: string | null;
    tvdb_id: number | null;
};

export class TMDBClient {
    private readonly httpClient: HttpClient;
    private readonly apiKey: string;

    constructor(apiKey: string) {
        this.apiKey = apiKey;
        this.httpClient = new HttpClient({
            baseURL: "https://api.themoviedb.org/3",
            timeout: 10000,
        });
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
