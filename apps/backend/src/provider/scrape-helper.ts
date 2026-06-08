import { Torrent } from "../model/enriched-torrent";
import { parseBytes } from "../common/utils";

interface ElementNode {
    type: "tag";
    attribs: Record<string, string | undefined>;
    children: AnyNode[];
}

interface TextNode {
    type: "text";
    data: string;
}

interface OtherNode {
    type: string;
    attribs?: Record<string, string | undefined>;
    children?: AnyNode[];
    data?: string;
}

type AnyNode = ElementNode | TextNode | OtherNode;
type ParseDocument = (rawDocument: string) => { children: AnyNode[] };
type SelectAll = (cssSelector: string, elements: AnyNode[]) => AnyNode[];
type SelectOne = (cssSelector: string, elements: AnyNode[]) => AnyNode | null;

interface ScraperDependencies {
    parseDocument: ParseDocument;
    selectAll: SelectAll;
    selectOne: SelectOne;
}

let scraperDependenciesPromise: Promise<ScraperDependencies> | undefined;

/**
 * Scrape torrents from HTML using htmlparser2 + css-select.
 * Replaces cheerio to save ~320 KB in bundle size.
 */
export async function scrapeTorrents({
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
}): Promise<Torrent[]> {
    const { parseDocument, selectAll, selectOne } =
        await loadScraperDependencies();
    const document = parseDocument(rawDocument);
    const torrents: Torrent[] = [];
    const elements = selectAll(cssSelector, document.children);

    for (const element of elements) {
        if (!isElementNode(element)) continue;

        const name = parseTitle(element, titleSelector, selectOne);
        if (!name || name.length === 0) {
            continue;
        }

        const hash = parseHash(element, hashSelector, selectOne);
        if (!hash) {
            continue;
        }

        const seeds = parseSeeders(element, seedersSelector, selectOne);
        const size = parseSize(element, sizeSelector, selectOne);

        torrents.push({
            name,
            hash: hash.toLowerCase(),
            seeds,
            size,
        });
    }
    return torrents;
}

function loadScraperDependencies(): Promise<ScraperDependencies> {
    scraperDependenciesPromise ??= Promise.all([
        import(/* webpackMode: "eager" */ "htmlparser2"),
        import(/* webpackMode: "eager" */ "css-select"),
    ]).then(([htmlparser2, cssSelect]) => ({
        parseDocument: htmlparser2.parseDocument as ParseDocument,
        selectAll: cssSelect.selectAll as unknown as SelectAll,
        selectOne: cssSelect.selectOne as unknown as SelectOne,
    }));

    return scraperDependenciesPromise;
}

function isElementNode(node: AnyNode): node is ElementNode {
    return node.type === "tag";
}

function isTextNode(node: AnyNode): node is TextNode {
    return node.type === "text" && typeof node.data === "string";
}

function parseSeeders(
    element: ElementNode,
    cssSelector: string,
    selectOne: SelectOne,
): number {
    const rawSeeders = getText(element, cssSelector, selectOne);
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

function parseSize(
    element: ElementNode,
    cssSelector: string,
    selectOne: SelectOne,
): number {
    const rawSize = getText(element, cssSelector, selectOne);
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

function parseHash(
    element: ElementNode,
    cssSelector: string,
    selectOne: SelectOne,
): string | undefined {
    const rawHash = getAttribute(element, cssSelector, "href", selectOne);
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
    element: ElementNode,
    cssSelector: string,
    selectOne: SelectOne,
): string | undefined {
    const name = getText(element, cssSelector, selectOne);
    if (!name || name.length === 0) {
        return undefined;
    }
    return name;
}

/**
 * Get text content from an element matching the CSS selector
 */
function getText(
    element: ElementNode,
    cssSelector: string,
    selectOne: SelectOne,
): string {
    const selected = selectOne(cssSelector, [element]);
    if (!selected || !isElementNode(selected)) {
        return "";
    }

    return getTextContent(selected);
}

/**
 * Get attribute value from an element matching the CSS selector
 */
function getAttribute(
    element: ElementNode,
    cssSelector: string,
    attributeName: string,
    selectOne: SelectOne,
): string | undefined {
    const selected = selectOne(cssSelector, [element]);
    if (!selected || !isElementNode(selected)) {
        return undefined;
    }

    return selected.attribs[attributeName];
}

/**
 * Extract all text content from an element and its children
 */
function getTextContent(node: AnyNode): string {
    if (isTextNode(node)) {
        return node.data;
    }

    if (isElementNode(node)) {
        return node.children.map(getTextContent).join("");
    }

    return "";
}
