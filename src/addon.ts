import { Manifest } from "./model/manifest";
import { ContentType } from "./model/content-type";

export class Addon {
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
}
