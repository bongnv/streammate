import { beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./errors";
import { setSecretKey } from "../auth/secret-key";
import {
  archiveTorrent,
  restoreTorrent,
  cacheTorrent,
  removeTorrentFromTorBox,
  resetCooldown,
  createTorrent,
  getTorrentByHash,
  getFiles,
  lookupImdb,
  listTorrentsForReview,
  updateTorrent,
} from "./torrents";

const HASH = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const TORRENT = {
  hash: HASH,
  name: "Example.Movie.2026.1080p",
  size: 1500,
  seeders: 24,
  imdbCode: "tt1234567",
  lastCachedAt: "2026-06-08T00:00:00.000Z",
};
const CACHE_RESULT = {
  hash: HASH,
  torrentId: 42,
  name: "Example.Movie.2026.1080p",
  size: 1500,
  downloadState: "downloading",
  downloadFinished: false,
  downloadPresent: false,
  alreadyAdded: false,
};

describe("torrent API client", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    setSecretKey("secret");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(jsonResponse(TORRENT));
  });

  test("keeps the review flag on unassigned files", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        torrent: { ...TORRENT, fallbackCount: 1 },
        files: [
          {
            id: 1,
            path: "Unknown.mkv",
            size: 200000000,
            imdbCode: null,
            season: null,
            episode: null,
            lookupPending: false,
            fallback: true,
            unsupported: false,
          },
        ],
      }),
    );
    const result = await getFiles(HASH);
    expect(result.files[0]).toMatchObject({ imdbCode: null, fallback: true });
    expect(result.torrent.fallbackCount).toBe(1);
  });

  test.each([true, false])(
    "reads known TorBox status: %s",
    async (inTorBox) => {
      fetchMock.mockResolvedValue(jsonResponse({ ...TORRENT, inTorBox }));
      expect((await getTorrentByHash(HASH)).inTorBox).toBe(inTorBox);
    },
  );

  test("treats a malformed optional TorBox status as absent", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...TORRENT, inTorBox: "false" }),
    );
    expect(await getTorrentByHash(HASH)).not.toHaveProperty("inTorBox");
  });

  test("removes a TorBox torrent using DELETE", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ inTorBox: false }))
      .mockResolvedValueOnce(jsonResponse({}));
    await removeTorrentFromTorBox(HASH);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}/cache`,
      expect.objectContaining({ method: "DELETE" }),
    );
    await expect(removeTorrentFromTorBox(HASH)).rejects.toThrow(
      "TorBox removal could not be verified",
    );
  });

  test("gets a torrent by hash", async () => {
    await getTorrentByHash(HASH);

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  test("looks up saved details and torrents by IMDb code", async () => {
    const details = {
      kind: "movie",
      title: "Stored title",
      year: 2026,
      runtimeMinutes: 110,
    };
    const lastIndexedAt = "2026-06-06T00:00:00.000Z";
    fetchMock.mockResolvedValue(
      jsonResponse({
        imdbCode: TORRENT.imdbCode,
        details,
        lastIndexedAt,
        torrents: [TORRENT],
      }),
    );

    const result = await lookupImdb("tt1234567");
    expect(result.imdbCode).toBe(TORRENT.imdbCode);
    expect(result.details).toEqual(details);
    expect(result.lastIndexedAt).toEqual(new Date(lastIndexedAt));
    expect(result.torrents).toHaveLength(1);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/imdb/tt1234567",
      expect.objectContaining({ method: "GET" }),
    );
  });

  test("normalizes legacy list response fields", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        torrents: [
          {
            _id: HASH,
            name: TORRENT.name,
            size: "1.4GB",
            seeds: "24",
            imdbId: 1234567,
            updatedAt: "not-a-date",
            lastCachedAt: "2026-06-08T00:00:00.000Z",
          },
        ],
      }),
    );

    const result = await listTorrentsForReview();

    expect(result).toEqual([
      {
        hash: HASH,
        name: TORRENT.name,
        size: Math.floor(1.4 * (1 << 30)),
        seeders: 24,
        imdbCode: "tt1234567",
        lastCachedAt: new Date(TORRENT.lastCachedAt),
      },
    ]);
  });

  test("rejects invalid sizes before rendering a torrent", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...TORRENT, size: -1 }));
    await expect(getTorrentByHash(HASH)).rejects.toBeInstanceOf(ApiError);
  });

  test("treats malformed cache times as absent", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...TORRENT,
        lastCachedAt: "not-a-date",
        updatedAt: "2026-06-09T00:00:00.000Z",
      }),
    );

    const result = await getTorrentByHash(HASH);

    expect(result.lastCachedAt).toBeUndefined();
    expect(result.updatedAt).toEqual(new Date("2026-06-09T00:00:00.000Z"));
  });

  test("treats malformed optional IMDb details as absent", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        imdbCode: TORRENT.imdbCode,
        details: { kind: "series", title: " ", year: -1, runtimeMinutes: "90" },
        lastIndexedAt: "not-a-date",
        torrents: [],
      }),
    );
    const result = await lookupImdb(TORRENT.imdbCode);
    expect(result.details).toEqual({ kind: "series" });
    expect(result.lastIndexedAt).toBeUndefined();
    expect(result.torrents).toEqual([]);
  });

  test("rejects unexpected list response shapes", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [] }));

    await expect(lookupImdb("tt1234567")).rejects.toBeInstanceOf(ApiError);
  });

  test("creates a torrent", async () => {
    await createTorrent(TORRENT);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/torrents",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(TORRENT),
      }),
    );
  });

  test("updates a torrent", async () => {
    await updateTorrent(HASH, {
      name: TORRENT.name,
      size: TORRENT.size,
      seeders: TORRENT.seeders,
      imdbCode: TORRENT.imdbCode,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}`,
      expect.objectContaining({ method: "PUT" }),
    );
  });

  test("resets only the selected torrent's cooldown", async () => {
    fetchMock.mockResolvedValue(jsonResponse(TORRENT));
    const result = await resetCooldown(HASH);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}/reset-cooldown`,
      expect.objectContaining({ method: "POST", body: undefined }),
    );
    expect(result.lastCachedAt).toEqual(new Date(TORRENT.lastCachedAt));
  });

  test("archives a torrent", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ...TORRENT, archived: true }));

    const result = await archiveTorrent(HASH);

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}/archive`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(result).toEqual({
      ...TORRENT,
      lastCachedAt: new Date(TORRENT.lastCachedAt),
      archived: true,
    });
  });

  test.each([undefined, "tt1234567"])(
    "restores with replacement code %s",
    async (imdbCode) => {
      fetchMock.mockResolvedValue(jsonResponse(TORRENT));
      const result = await restoreTorrent(HASH, imdbCode);
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/torrents/${HASH}/restore`,
        expect.objectContaining({
          method: "POST",
          body: imdbCode ? JSON.stringify({ imdbCode }) : undefined,
        }),
      );
      expect(result.archived).toBeFalsy();
    },
  );

  test("caches a torrent in TorBox", async () => {
    fetchMock.mockResolvedValue(jsonResponse(CACHE_RESULT));

    const result = await cacheTorrent(HASH);

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}/cache`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(result).toEqual(CACHE_RESULT);
  });
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "Content-Type": "application/json",
    },
  });
}
