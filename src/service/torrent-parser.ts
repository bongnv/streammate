import { Metadata } from "../model/enriched-torrent";

export function parseMetadata(name: string): Metadata {
    return {
        title: name,
    };
}
