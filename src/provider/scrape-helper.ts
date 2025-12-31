import { parseDocument } from "htmlparser2";
import { selectAll, selectOne } from "css-select";
import type { Element, AnyNode } from "domhandler";

import { Torrent } from "../model/enriched-torrent";
import { parseBytes } from "../common/utils";

/**
 * Scrape torrents from HTML using htmlparser2 + css-select.
 * Replaces cheerio to save ~320 KB in bundle size.
 */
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
    const document = parseDocument(rawDocument);
    const torrents: Torrent[] = [];
    const elements = selectAll(cssSelector, document.children);

    for (const element of elements) {
        if (element.type !== "tag") continue;

        const name = parseTitle(element, titleSelector);
        if (!name || name.length === 0) {
            continue;
        }

        const hash = parseHash(element, hashSelector);
        if (!hash) {
            continue;
        }

        const seeds = parseSeeders(element, seedersSelector);
        const size = parseSize(element, sizeSelector);

        torrents.push({
            name,
            hash: hash.toLowerCase(),
            seeds,
            size,
        });
    }
    return torrents;
}

function parseSeeders(element: Element, cssSelector: string): number {
    const rawSeeders = getText(element, cssSelector);
    if (!rawSeeders) {
        return 0;
    }

    try {
        return parseInt(rawSeeders, 10);
    } catch (e) {
        console.info(`Failed to parse seeders ${rawSeeders}`, e);
        return 0;
    }
}

function parseSize(element: Element, cssSelector: string): number {
    const rawSize = getText(element, cssSelector);
    if (!rawSize) {
        return 0;
    }

    try {
        return parseBytes(rawSize);
    } catch (e) {
        console.info(`Failed to parse size ${rawSize}`, e);
        return 0;
    }
}

function parseHash(element: Element, cssSelector: string): string | undefined {
    const rawHash = getAttribute(element, cssSelector, "href");
    if (!rawHash) {
        return undefined;
    }

    const matcher = rawHash.match(/([A-Fa-f0-9]{40})/i);
    if (matcher) {
        return matcher[1].toLowerCase();
    }

    return undefined;
}

function parseTitle(element: Element, cssSelector: string): string | undefined {
    const name = getText(element, cssSelector);
    if (!name || name.length === 0) {
        return undefined;
    }
    return name;
}

/**
 * Get text content from an element matching the CSS selector
 */
function getText(element: Element, cssSelector: string): string {
    const selected = selectOne(cssSelector, [element]);
    if (!selected || selected.type !== "tag") {
        return "";
    }

    return getTextContent(selected);
}

/**
 * Get attribute value from an element matching the CSS selector
 */
function getAttribute(
    element: Element,
    cssSelector: string,
    attributeName: string,
): string | undefined {
    const selected = selectOne(cssSelector, [element]);
    if (!selected || selected.type !== "tag") {
        return undefined;
    }

    return selected.attribs[attributeName];
}

/**
 * Extract all text content from an element and its children
 */
function getTextContent(node: AnyNode): string {
    if (node.type === "text") {
        return node.data;
    }

    if (node.type === "tag") {
        return node.children.map(getTextContent).join("");
    }

    return "";
}
