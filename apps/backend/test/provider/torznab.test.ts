import { TorznabProvider } from "../../src/provider/torznab";
import { ContentType, MediaInfo } from "../../src/model/media-info";

const HASH = "0123456789abcdef0123456789abcdef01234567";
const FALLBACK_HASH = "abcdef0123456789abcdef0123456789abcdef01";

function createXmlResponse(xml: string): Response {
    return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Headers({ "content-type": "application/xml" }),
        text: () => Promise.resolve(xml),
        json: () => Promise.resolve({}),
    } as Response;
}

function rss(items: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
    <channel>
        ${items}
    </channel>
</rss>`;
}

function itemXml({
    title = "The Matrix 1999 1080p BluRay",
    hash = HASH,
}: {
    title?: string;
    hash?: string;
} = {}): string {
    return `<item>
    <title>${title}</title>
    <guid>magnet:?xt=urn:btih:${hash}</guid>
    <enclosure url="https://indexer.example/download/1" length="123456789" />
    <torznab:attr name="seeders" value="42" />
    <torznab:attr name="size" value="123456789" />
</item>`;
}

beforeEach(() => {
    jest.restoreAllMocks();
});

test("searches movies by keyword", async () => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(createXmlResponse(rss(itemXml())));
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example/api",
        apiKey: "secret",
    });

    const torrents = await provider.searchTorrents(
        "the matrix",
        new MediaInfo({
            contentType: ContentType.MOVIE,
            imdbCode: "tt0133093",
        }),
    );

    expect(torrents).toEqual([
        {
            hash: HASH,
            name: "The Matrix 1999 1080p BluRay",
            seeds: 42,
            size: 123456789,
        },
    ]);

    const url = new URL(fetchSpy.mock.calls[0][0] as string);
    expect(url.toString().startsWith("https://indexer.example/api?")).toBe(
        true,
    );
    expect(url.searchParams.get("t")).toBe("search");
    expect(url.searchParams.get("q")).toBe("the matrix");
    expect(url.searchParams.get("apikey")).toBe("secret");
    expect(url.searchParams.get("extended")).toBe("1");
    expect(url.searchParams.get("o")).toBe("xml");
});

test("searches series by keyword using the generic search endpoint", async () => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(createXmlResponse(rss(itemXml())));
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example",
    });

    await provider.searchTorrents(
        "house",
        new MediaInfo({
            contentType: ContentType.SERIES,
            imdbCode: "tt0412142",
            season: "1",
            episode: "2",
        }),
    );

    const url = new URL(fetchSpy.mock.calls[0][0] as string);
    expect(url.toString().startsWith("https://indexer.example/api?")).toBe(
        true,
    );
    expect(url.searchParams.get("t")).toBe("search");
    expect(url.searchParams.get("q")).toBe("house");
    expect(url.searchParams.has("season")).toBe(false);
    expect(url.searchParams.has("ep")).toBe(false);
});

test("searches movies by numeric imdb id first", async () => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(createXmlResponse(rss(itemXml())));
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example/api",
    });
    const mediaInfo = new MediaInfo({
        contentType: ContentType.MOVIE,
        imdbCode: "tt0133093",
    });

    const torrents = await provider.fetchMovieTorrents(mediaInfo);

    expect(torrents[0].hash).toBe(HASH);
    expect(torrents[0].mediaInfo).toBe(mediaInfo);
    const url = new URL(fetchSpy.mock.calls[0][0] as string);
    expect(url.searchParams.get("t")).toBe("movie");
    expect(url.searchParams.get("imdbid")).toBe("0133093");
});

test("searches Magnetz episodes with an API key and a numeric IMDb ID", async () => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(createXmlResponse(rss(itemXml())));
    const provider = new TorznabProvider({
        apiUrl: "https://magnetz.eu/api/torznab/",
        apiKey: " mgz_example ",
    });

    await provider.fetchEpisodeTorrents(
        new MediaInfo({
            contentType: ContentType.SERIES,
            imdbCode: "tt0412142",
            season: "1",
            episode: "2",
        }),
    );

    const url = new URL(fetchSpy.mock.calls[0][0] as string);
    expect(url.origin).toBe("https://magnetz.eu");
    expect(url.pathname).toBe("/api/torznab");
    expect(url.searchParams.get("apikey")).toBe("mgz_example");
    expect(url.searchParams.get("t")).toBe("tvsearch");
    expect(url.searchParams.get("imdbid")).toBe("0412142");
    expect(url.searchParams.get("season")).toBe("1");
    expect(url.searchParams.get("ep")).toBe("2");
});

test.each([
    [401, 100, "HTTP 401"],
    [402, 101, "HTTP 402"],
    [200, 101, "Torznab error 101"],
])("reports Magnetz errors safely (HTTP %i)", async (status, code, message) => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(
            new Response(
                `<error code="${code}" description="Key: mgz_example" />`,
                { status },
            ),
        );
    const provider = new TorznabProvider({
        apiUrl: "https://magnetz.eu/api/torznab",
        apiKey: "mgz_example",
    });

    await expect(
        provider.fetchMovieTorrents(
            new MediaInfo({
                contentType: ContentType.MOVIE,
                imdbCode: "tt0133093",
            }),
        ),
    ).rejects.toHaveProperty("message", message);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("skips the prefixed IMDb retry when disabled", async () => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(createXmlResponse(rss("")));
    const provider = new TorznabProvider({
        apiUrl: "https://magnetz.eu/api/torznab",
        apiKey: "mgz_example",
        retryWithPrefixedImdbId: false,
    });

    await expect(
        provider.fetchMovieTorrents(
            new MediaInfo({
                contentType: ContentType.MOVIE,
                imdbCode: "tt0133093",
            }),
        ),
    ).resolves.toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("falls back to tt-prefixed imdb id when numeric imdb search is empty", async () => {
    const fetchSpy = jest
        .spyOn(global, "fetch")
        .mockResolvedValueOnce(createXmlResponse(rss("")))
        .mockResolvedValueOnce(
            createXmlResponse(rss(itemXml({ hash: FALLBACK_HASH }))),
        );
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example/api",
    });

    const torrents = await provider.fetchMovieTorrents(
        new MediaInfo({
            contentType: ContentType.MOVIE,
            imdbCode: "tt0133093",
        }),
    );

    expect(torrents[0].hash).toBe(FALLBACK_HASH);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(
        new URL(fetchSpy.mock.calls[0][0] as string).searchParams.get("imdbid"),
    ).toBe("0133093");
    expect(
        new URL(fetchSpy.mock.calls[1][0] as string).searchParams.get("imdbid"),
    ).toBe("tt0133093");
});

test("reads infohash attrs when guid and link do not contain hashes", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
        createXmlResponse(
            rss(`<item>
    <title>Attr Hash Movie 2024 2160p</title>
    <guid>https://indexer.example/details/1</guid>
    <enclosure url="https://indexer.example/download/1" length="987654321" />
    <newznab:attr name="infohash" value="${HASH}" />
    <newznab:attr name="seeders" value="7" />
</item>`),
        ),
    );
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example/api",
    });

    const torrents = await provider.searchTorrents(
        "attr hash",
        new MediaInfo({
            contentType: ContentType.MOVIE,
            imdbCode: "tt0133093",
        }),
    );

    expect(torrents).toEqual([
        {
            hash: HASH,
            name: "Attr Hash Movie 2024 2160p",
            seeds: 7,
            size: 987654321,
        },
    ]);
});

test("parses StremThru-style season items with magnet enclosure and no seeders", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
        createXmlResponse(
            rss(`<item>
<category>TV</category>
<enclosure url="magnet:?xt=urn:btih:002bcea4baa3a18d53c943631a219e850e2c2a67" length="4408113152" type="application/x-bittorrent;x-scheme-handler/magnet"/>
<guid>002bcea4baa3a18d53c943631a219e850e2c2a67</guid>
<link>
magnet:?xt=urn:btih:002bcea4baa3a18d53c943631a219e850e2c2a67
</link>
<pubDate>Tue, 02 Dec 2025 00:09:07 +0000</pubDate>
<title>House M.D. - Season 8 (LostFilm)</title>
<torznab:attr name="category" value="5000"/>
<torznab:attr name="imdb" value="0412142"/>
<torznab:attr name="infohash" value="002bcea4baa3a18d53c943631a219e850e2c2a67"/>
<torznab:attr name="magneturl" value="magnet:?xt=urn:btih:002bcea4baa3a18d53c943631a219e850e2c2a67"/>
<torznab:attr name="size" value="4408113152"/>
</item>`),
        ),
    );
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example/api",
    });

    const torrents = await provider.searchTorrents(
        "house",
        new MediaInfo({
            contentType: ContentType.SERIES,
            imdbCode: "tt0412142",
        }),
    );

    expect(torrents).toEqual([
        {
            hash: "002bcea4baa3a18d53c943631a219e850e2c2a67",
            name: "House M.D. - Season 8 (LostFilm)",
            seeds: 0,
            size: 4408113152,
        },
    ]);
});

test("parses Bitmagnet-style multi-season items with raw magnet query params", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
        createXmlResponse(
            rss(`<item>
<title>House (2004) S04-S08 1080p AMZN WEB-DL H265</title>
<guid>8552b9a97dca50d62b6a69726ea4ad5ba2d5ac91</guid>
<pubDate>Sat, 22 Feb 2025 12:39:39 +1000</pubDate>
<category>tv_show</category>
<size>141787844136</size>
<enclosure url="magnet:?xt=urn:btih:8552b9a97dca50d62b6a69726ea4ad5ba2d5ac91&dn=House+%282004%29+S04-S08+1080p+AMZN+WEB-DL+H265&xl=141787844136" length="141787844136" type="application/x-bittorrent;x-scheme-handler/magnet"/>
<torznab:attr name="infohash" value="8552b9a97dca50d62b6a69726ea4ad5ba2d5ac91"/>
<torznab:attr name="magneturl" value="magnet:?xt=urn:btih:8552b9a97dca50d62b6a69726ea4ad5ba2d5ac91&dn=House+%282004%29+S04-S08+1080p+AMZN+WEB-DL+H265&xl=141787844136"/>
<torznab:attr name="category" value="5000"/>
<torznab:attr name="size" value="141787844136"/>
<torznab:attr name="publishdate" value="Sat, 22 Feb 2025 12:39:39 +1000"/>
<torznab:attr name="seeders" value="0"/>
<torznab:attr name="leechers" value="2"/>
<torznab:attr name="peers" value="2"/>
<torznab:attr name="year" value="2004"/>
<torznab:attr name="season" value="8"/>
<torznab:attr name="resolution" value="1080p"/>
<torznab:attr name="tmdb" value="1408"/>
<torznab:attr name="imdb" value="0412142"/>
</item>`),
        ),
    );
    const provider = new TorznabProvider({
        apiUrl: "https://indexer.example/api",
    });

    const torrents = await provider.searchTorrents(
        "house",
        new MediaInfo({
            contentType: ContentType.SERIES,
            imdbCode: "tt0412142",
        }),
    );

    expect(torrents).toEqual([
        {
            hash: "8552b9a97dca50d62b6a69726ea4ad5ba2d5ac91",
            name: "House (2004) S04-S08 1080p AMZN WEB-DL H265",
            seeds: 0,
            size: 141787844136,
        },
    ]);
});
