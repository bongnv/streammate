import { Manifest } from "../model/manifest";
import { ContentType, MediaInfo } from "../model/media-info";

type StreamBehaviorHints = {
    filename: string;
    bingeGroup: string;
    videoSize: number;
};

type StreamItem = {
    url: string;
    name: string;
    title: string;
    behaviorHints?: StreamBehaviorHints;
};

type GetStreamsResponse = {
    streams: StreamItem[];
};

export class AddonService {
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
            catalogs: [],
            types: [ContentType.MOVIE, ContentType.SERIES],
            resources: [
                {
                    name: "stream",
                    types: [ContentType.MOVIE, ContentType.SERIES],
                    idPrefixes: ["tt"],
                },
            ],
        };
    }

    public getStreams(mediaInfo: MediaInfo): GetStreamsResponse {
        console.log("mediaInfo: ", mediaInfo);
        return {
            streams: [],
        };
    }
}
