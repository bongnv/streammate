import { ContentType } from "./media-info";

export type CatalogDefinition = {
    id: string;
    type: ContentType;
    name: string;
    extra?: CatalogExtra[];
};

export type CatalogExtra = {
    name: string;
    isRequired?: boolean;
    options?: string[];
};

export type MetaPreview = {
    id: string; // Stremio content ID, e.g. tt1234567 or tmdb:12345
    type: ContentType;
    name: string;
    poster?: string;
    posterShape?: "poster" | "square" | "landscape";
    background?: string;
    logo?: string;
    description?: string;
    releaseInfo?: string; // Year: "2024"
    imdbRating?: string; // "8.5"
};

// TMDB API response types
export type TMDBTvShow = {
    id: number;
    name: string;
    original_language: string;
    poster_path: string | null;
    backdrop_path: string | null;
    overview: string;
    first_air_date: string;
    vote_average: number;
};

export type TMDBMovie = {
    id: number;
    title: string;
    original_language: string;
    poster_path: string | null;
    backdrop_path: string | null;
    overview: string;
    release_date: string;
    vote_average: number;
};

export type TMDBExternalIds = {
    imdb_id: string | null;
    tvdb_id: number | null;
};

export type DiscoverParams = {
    language?: string; // "ko", "ja", "en"
    country?: string; // "KR", "JP", "US"
    genre?: number; // 18 (Drama), 16 (Animation)
    sortBy?: string; // "popularity.desc", "vote_average.desc"
    voteCountGte?: number; // Minimum votes
    firstAirDateGte?: string; // "2020-01-01"
};
