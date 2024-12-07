import axios, { AxiosInstance } from "axios";

import { MediaInfo, MediaMetaInfo, ContentType } from "../model/media-info";

export class MediaMetaService {
    private readonly metaClient: AxiosInstance;

    constructor() {
        this.metaClient = axios.create({
            baseURL: "https://v3-cinemeta.strem.io",
            timeout: 5000,
        });
    }

    public async fetchMetaInfo(mediaInfo: MediaInfo): Promise<MediaMetaInfo> {
        const response = await this.metaClient.get(
            `/meta/${mediaInfo.contentType}/${mediaInfo.imdbCode}.json`,
        );
        const metaResponse = response.data;
        const rawYear: string =
            metaResponse.meta.releaseInfo || metaResponse.meta.year || "";
        let fromYear: number;
        let toYear: number;
        if (mediaInfo.contentType == ContentType.MOVIE) {
            fromYear = parseInt(rawYear, 10);
            toYear = fromYear;
        } else {
            const rawYears = rawYear.split(/[–-]/);
            if (rawYears.length == 2) {
                fromYear = parseInt(rawYears[0], 10);
                if (rawYears[1] && rawYears[1].trim().length > 0) {
                    toYear = parseInt(rawYears[1], 10);
                } else {
                    toYear = new Date().getFullYear();
                }
            } else {
                fromYear = parseInt(rawYear, 10);
                toYear = new Date().getFullYear();
            }
        }

        return {
            name: metaResponse.meta.name,
            mediaInfo,
            fromYear,
            toYear,
        };
    }
}
