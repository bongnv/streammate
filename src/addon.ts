import { Manifest } from "./model/manifest";

export class Addon {
    public getManifest(): Manifest {
        return {
            id: "stremio.addon.streammate",
            name: "Stream Mate",
        };
    }
}
