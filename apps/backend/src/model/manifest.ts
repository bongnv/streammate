import { ContentType } from "./media-info";

export type Manifest = {
    id: string;
    name: string;
    description: string;
    version: string;
    resources: Resource[];
    types: ContentType[];
    idPrefixes: string[];
    catalogs: object[];
    behaviorHints: BehaviorHints;
};

export type Resource = ResourceItem | "catalog";

export type ResourceItem = {
    name: string;
    idPrefixes: string[];
    types: ContentType[];
};

export type BehaviorHints = {
    configurable: boolean;
    configurationRequired: boolean;
};
