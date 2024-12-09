import * as cheerio from "cheerio";

import { Torrent } from "../model/enriched-torrent";
import { parseBytes } from "../common/utils";

export function scrapeTorrents({
    rawDocument,
    cssSelector,
    titleSelector,
    hashSelector,
    sizeSelector,
    seedersSelector,
}: {
    rawDocument: string;
    cssSelector: string;
    titleSelector: string;
    hashSelector: string;
    sizeSelector: string;
    seedersSelector: string;
}): Torrent[] {
    const document = cheerio.load(rawDocument);
    const torrents: Torrent[] = [];
    document(cssSelector).each((_, node) => {
        const element = document(node);
        const name = parseTitle(element, titleSelector);
        if (!name || name.length == 0) {
            return;
        }

        const hash = parseHash(element, hashSelector);
        if (!hash) {
            return;
        }

        const seeds = parseSeeders(element, seedersSelector);
        const size = parseSize(element, sizeSelector);

        torrents.push({
            name,
            hash: hash.toLowerCase(),
            seeds,
            size,
        });
    });
    return torrents;
}

function parseSeeders(element: cheerio.Cheerio, cssSelector: string): number {
    const rawSeeders = element.find(cssSelector).text();
    if (!rawSeeders) {
        return 0;
    }

    try {
        return parseInt(rawSeeders, 10);
    } catch (e) {
        console.log(`Failed to parse seeders ${rawSeeders}`, e);
        return 0;
    }
}

function parseSize(element: cheerio.Cheerio, cssSelector: string): number {
    const rawSize = element.find(cssSelector).text();
    if (!rawSize) {
        return 0;
    }

    try {
        return parseBytes(rawSize);
    } catch (e) {
        console.log(`Failed to parse size ${rawSize}`, e);
        return 0;
    }
}

function parseHash(
    element: cheerio.Cheerio,
    cssSelector: string,
): string | undefined {
    const rawHash = element.find(cssSelector).attr("href");
    if (!rawHash) {
        return undefined;
    }

    const matcher = rawHash.match(/([A-Fa-f0-9]{40})/i);
    if (matcher) {
        return matcher[1].toLowerCase();
    }

    return undefined;
}

function parseTitle(
    element: cheerio.Cheerio,
    cssSelector: string,
): string | undefined {
    const name = element.find(cssSelector).text();
    if (!name || name.length == 0) {
        return undefined;
    }
    return name;
}
