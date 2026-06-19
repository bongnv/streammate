import { TMDBClient } from "../client/tmdb-client";
import { ParsedMediaInfoRequest } from "../common/utils";
import { AppError } from "../common/error";
import { ContentType, MediaInfo } from "../model/media-info";

export class MediaInfoResolver {
    constructor(private readonly tmdbClient: TMDBClient) {}

    public async resolve(request: ParsedMediaInfoRequest): Promise<MediaInfo> {
        if (request.source === "imdb") {
            return request.mediaInfo;
        }

        const externalIds =
            request.contentType === ContentType.SERIES
                ? await this.tmdbClient.getTvExternalIds(request.tmdbId)
                : await this.tmdbClient.getMovieExternalIds(request.tmdbId);

        if (!externalIds.imdb_id) {
            throw new AppError(
                404,
                `No IMDb ID found for TMDB ID ${request.tmdbId}`,
            );
        }

        return new MediaInfo({
            contentType: request.contentType,
            imdbCode: externalIds.imdb_id,
            season: request.season,
            episode: request.episode,
        });
    }
}
