import { HttpClient } from "../common/http-client";
import { REQUEST_TIMEOUT } from "../common/constants";
import { EnrichedTorrent, Torrent } from "../model/enriched-torrent";
import { MediaInfo } from "../model/media-info";
import { parseMetadata } from "../service/torrent-parser";
import {
    CompleteSeriesTorrentProvider,
    EpisodeTorrentProvider,
    MovieTorrentProvider,
    SeasonPackTorrentProvider,
    TorrentSearchProvider,
} from "./types";

type TorznabSearchType = "search" | "movie" | "tvsearch";

interface TorznabProviderOptions {
    apiUrl: string;
    apiKey?: string;
    name?: string;
    retryWithPrefixedImdbId?: boolean;
}

interface TorznabQuery {
    t: TorznabSearchType;
    q?: string;
    imdbid?: string;
    season?: number;
    ep?: number;
}

interface XmlElement {
    type: "tag";
    name: string;
    attribs: Record<string, string | undefined>;
    children: XmlNode[];
}

interface XmlText {
    type: "text";
    data: string;
}

interface XmlOther {
    type: string;
    name?: string;
    attribs?: Record<string, string | undefined>;
    children?: XmlNode[];
    data?: string;
}

type XmlNode = XmlElement | XmlText | XmlOther;
type ParseDocument = (
    rawDocument: string,
    options?: { xmlMode?: boolean },
) => { children: XmlNode[] };

let parseDocumentPromise: Promise<ParseDocument> | undefined;

export class TorznabProvider
    implements
        TorrentSearchProvider,
        MovieTorrentProvider,
        CompleteSeriesTorrentProvider,
        SeasonPackTorrentProvider,
        EpisodeTorrentProvider
{
    private readonly torznabClient = new HttpClient({
        timeout: REQUEST_TIMEOUT,
    });
    private readonly apiUrl: string;
    private readonly apiKey?: string;
    private readonly name: string;
    private readonly retryWithPrefixedImdbId: boolean;

    constructor({
        apiUrl,
        apiKey,
        name = "Torznab",
        retryWithPrefixedImdbId = true,
    }: TorznabProviderOptions) {
        this.apiUrl = normalizeApiUrl(apiUrl);
        this.apiKey = apiKey?.trim() || undefined;
        this.name = name;
        this.retryWithPrefixedImdbId = retryWithPrefixedImdbId;
    }

    public getName(): string {
        return this.name;
    }

    public async searchTorrents(
        keyword: string,
        mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const torrents = await this.queryTorrents(
            this.buildKeywordQuery(keyword, mediaInfo),
        );
        console.debug(`Found ${torrents.length} from ${this.getName()}`);
        return torrents;
    }

    public async fetchMovieTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.queryImdbTorrents(
            { t: "movie" },
            mediaInfo,
        );
        console.debug(`Found ${torrents.length} movies from ${this.getName()}`);
        return this.enrichTorrents(torrents, mediaInfo);
    }

    public async fetchCompleteSeriesTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.queryImdbTorrents(
            { t: "tvsearch" },
            mediaInfo,
        );
        console.debug(
            `Found ${torrents.length} complete series from ${this.getName()}`,
        );
        return this.enrichTorrents(torrents, mediaInfo);
    }

    public async fetchSeasonPackTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.queryImdbTorrents(
            { t: "tvsearch", season: mediaInfo.season },
            mediaInfo,
        );
        console.debug(
            `Found ${torrents.length} season packs from ${this.getName()}`,
        );
        return this.enrichTorrents(torrents, mediaInfo);
    }

    public async fetchEpisodeTorrents(
        mediaInfo: MediaInfo,
    ): Promise<EnrichedTorrent[]> {
        const torrents = await this.queryImdbTorrents(
            {
                t: "tvsearch",
                season: mediaInfo.season,
                ep: mediaInfo.episode,
            },
            mediaInfo,
        );
        console.debug(
            `Found ${torrents.length} episodes from ${this.getName()}`,
        );
        return this.enrichTorrents(torrents, mediaInfo);
    }

    private buildKeywordQuery(
        keyword: string,
        _mediaInfo: MediaInfo,
    ): TorznabQuery {
        return { t: "search", q: keyword };
    }

    private async queryImdbTorrents(
        query: Omit<TorznabQuery, "imdbid">,
        mediaInfo: MediaInfo,
    ): Promise<Torrent[]> {
        const torrents = await this.queryTorrents({
            ...query,
            imdbid: stripImdbPrefix(mediaInfo.imdbCode),
        });

        if (torrents.length > 0 || !this.retryWithPrefixedImdbId) {
            return torrents;
        }

        return await this.queryTorrents({
            ...query,
            imdbid: mediaInfo.imdbCode,
        });
    }

    private async queryTorrents(query: TorznabQuery): Promise<Torrent[]> {
        const response = await this.torznabClient.get(this.apiUrl, {
            params: this.buildRequestParams(query),
            // An upstream error page can echo the query string and API key.
            includeErrorBody: !this.apiKey,
        });
        const xml = await response.text();

        return parseTorznabItems(xml);
    }

    private buildRequestParams(
        query: TorznabQuery,
    ): Record<string, string | number> {
        const params: Record<string, string | number> = {
            t: query.t,
            extended: 1,
            o: "xml",
        };

        if (this.apiKey) {
            params.apikey = this.apiKey;
        }

        if (query.q) {
            params.q = query.q;
        }

        if (query.imdbid) {
            params.imdbid = query.imdbid;
        }

        if (query.season && query.season > 0) {
            params.season = query.season;
        }

        if (query.ep && query.ep > 0) {
            params.ep = query.ep;
        }

        return params;
    }

    private enrichTorrents(
        torrents: Torrent[],
        mediaInfo: MediaInfo,
    ): EnrichedTorrent[] {
        return torrents.map((torrent) => ({
            ...torrent,
            mediaInfo,
            metadata: parseMetadata(torrent.name),
        }));
    }
}

async function parseTorznabItems(xml: string): Promise<Torrent[]> {
    const parseDocument = await loadParseDocument();
    const document = parseDocument(xml, { xmlMode: true });
    const error = document.children.find(
        (node): node is XmlElement =>
            isXmlElement(node) && isTagName(node, "error"),
    );
    if (error) {
        const code = getAttribute(error, "code");
        throw new Error(
            code && /^\d+$/.test(code)
                ? `Torznab error ${code}`
                : "Torznab search failed",
        );
    }

    return findDescendants(document.children, "item")
        .map(parseTorznabItem)
        .filter((torrent): torrent is Torrent => torrent !== undefined);
}

function parseTorznabItem(item: XmlElement): Torrent | undefined {
    const name = getChildText(item, "title");
    if (!name) {
        return undefined;
    }

    const attributes = getTorznabAttributes(item);
    const enclosure = findChild(item, "enclosure");
    const enclosureUrl = enclosure ? getAttribute(enclosure, "url") : undefined;
    const hash = findInfoHash([
        attributes.get("infohash"),
        attributes.get("info_hash"),
        attributes.get("magneturl"),
        attributes.get("magneturi"),
        attributes.get("magnet"),
        getChildText(item, "guid"),
        getChildText(item, "link"),
        enclosureUrl,
    ]);

    if (!hash) {
        return undefined;
    }

    return {
        hash,
        name,
        seeds: parseNumericAttribute(attributes, ["seeders", "seeds", "seed"]),
        size: parseNumericValue(
            attributes.get("size") ||
                (enclosure ? getAttribute(enclosure, "length") : undefined) ||
                getChildText(item, "size"),
        ),
    };
}

function loadParseDocument(): Promise<ParseDocument> {
    parseDocumentPromise ??= import(
        /* webpackMode: "eager" */ "htmlparser2"
    ).then((htmlparser2) => htmlparser2.parseDocument as ParseDocument);

    return parseDocumentPromise;
}

function normalizeApiUrl(apiUrl: string): string {
    const trimmedApiUrl = apiUrl.trim().replace(/\/+$/, "");

    if (
        trimmedApiUrl.endsWith("/api") ||
        trimmedApiUrl.endsWith("/api/torznab")
    ) {
        return trimmedApiUrl;
    }

    return `${trimmedApiUrl}/api`;
}

function stripImdbPrefix(imdbCode: string): string {
    return imdbCode.replace(/^tt/i, "");
}

function getTorznabAttributes(item: XmlElement): Map<string, string> {
    const attributes = new Map<string, string>();

    for (const child of item.children) {
        if (!isXmlElement(child) || !isTagName(child, "attr")) {
            continue;
        }

        const name = getAttribute(child, "name")?.toLowerCase();
        const value = getAttribute(child, "value");
        if (name && value) {
            attributes.set(name, value);
        }
    }

    return attributes;
}

function findInfoHash(values: Array<string | undefined>): string | undefined {
    for (const value of values) {
        const hash = extractInfoHash(value);
        if (hash) {
            return hash;
        }
    }

    return undefined;
}

function extractInfoHash(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }

    const btihMatch = value.match(/btih:([a-z2-7]{32}|[a-f0-9]{40})/i);
    if (btihMatch) {
        return normalizeInfoHash(btihMatch[1]);
    }

    const hexMatch = value.match(/\b([a-f0-9]{40})\b/i);
    if (hexMatch) {
        return hexMatch[1].toLowerCase();
    }

    return undefined;
}

function normalizeInfoHash(hash: string): string | undefined {
    if (/^[a-f0-9]{40}$/i.test(hash)) {
        return hash.toLowerCase();
    }

    if (/^[a-z2-7]{32}$/i.test(hash)) {
        return base32ToHex(hash);
    }

    return undefined;
}

function base32ToHex(value: string): string {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const bits = value
        .toUpperCase()
        .split("")
        .map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0"))
        .join("");

    return bits
        .match(/.{1,4}/g)!
        .slice(0, 40)
        .map((chunk) => parseInt(chunk, 2).toString(16))
        .join("");
}

function parseNumericAttribute(
    attributes: Map<string, string>,
    names: string[],
): number {
    for (const name of names) {
        const parsed = parseNumericValue(attributes.get(name));
        if (parsed > 0) {
            return parsed;
        }
    }

    return 0;
}

function parseNumericValue(value: string | undefined): number {
    if (!value) {
        return 0;
    }

    const parsed = parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : 0;
}

function findDescendants(nodes: XmlNode[], tagName: string): XmlElement[] {
    const matches: XmlElement[] = [];

    for (const node of nodes) {
        if (!isXmlElement(node)) {
            continue;
        }

        if (isTagName(node, tagName)) {
            matches.push(node);
        }

        matches.push(...findDescendants(node.children, tagName));
    }

    return matches;
}

function findChild(
    element: XmlElement,
    tagName: string,
): XmlElement | undefined {
    return element.children.find(
        (child): child is XmlElement =>
            isXmlElement(child) && isTagName(child, tagName),
    );
}

function getChildText(
    element: XmlElement,
    tagName: string,
): string | undefined {
    const child = findChild(element, tagName);
    if (!child) {
        return undefined;
    }

    const text = getTextContent(child).trim();
    return text || undefined;
}

function getTextContent(node: XmlNode): string {
    if (isXmlText(node)) {
        return node.data;
    }

    if (isXmlElement(node)) {
        return node.children.map(getTextContent).join("");
    }

    return "";
}

function getAttribute(
    element: XmlElement,
    attributeName: string,
): string | undefined {
    const attribute = Object.entries(element.attribs).find(
        ([name]) => name.toLowerCase() === attributeName.toLowerCase(),
    );

    return attribute?.[1];
}

function isTagName(element: XmlElement, tagName: string): boolean {
    const normalizedName = element.name.toLowerCase();
    const normalizedTagName = tagName.toLowerCase();
    return (
        normalizedName === normalizedTagName ||
        normalizedName.endsWith(`:${normalizedTagName}`)
    );
}

function isXmlElement(node: XmlNode): node is XmlElement {
    return node.type === "tag" && typeof node.name === "string";
}

function isXmlText(node: XmlNode): node is XmlText {
    return node.type === "text" && typeof node.data === "string";
}
