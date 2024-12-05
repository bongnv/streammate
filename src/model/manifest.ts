import { ContentType } from "./content-type";

export type Manifest = {
    id: string;
    name: string;
    description: string;
    version: string;
    resources: ResourceItem[];
    types: ContentType[];
    idPrefixes: string[];
    catalogs: object[];
    behaviorHints: BehaviorHints;
};

export type ResourceItem = {
    name: string;
    idPrefixes: string[];
    types: ContentType[];
};

export type BehaviorHints = {
    configurable: boolean;
    configurationRequired: boolean;
};
