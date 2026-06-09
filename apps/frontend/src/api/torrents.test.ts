import { beforeEach, describe, expect, test, vi } from "vitest";
import { setSecretKey } from "../auth/session-key";
import {
  createTorrent,
  getTorrentByHash,
  listTorrentsByImdbCode,
  updateTorrent,
} from "./torrents";

const HASH = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
const TORRENT = {
  hash: HASH,
  name: "Example.Movie.2026.1080p",
  size: 1500,
  seeders: 24,
  imdbCode: "tt1234567",
};

describe("torrent API client", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    window.sessionStorage.clear();
    setSecretKey("secret");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(jsonResponse(TORRENT));
  });

  test("gets a torrent by hash", async () => {
    await getTorrentByHash(HASH);

    expect(fetchMock).toHaveBeenCalledWith(
      `/api/torrents/${HASH}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  test("lists torrents by IMDb code", async () => {
    fetchMock.mockResolvedValue(jsonResponse([TORRENT]));

    await listTorrentsByImdbCode("tt1234567");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/torrents?imdbCode=tt1234567",
      expect.objectContaining({ method: "GET" }),
    );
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
});

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "Content-Type": "application/json",
    },
  });
}
