import { MantineProvider } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiAuthenticationError, ApiError } from "./api/errors";
import versionFile from "../../backend/VERSION?raw";
import { App } from "./App";
import {
  getFiles,
  reprocessFiles,
  updateFiles,
  archiveTorrent,
  getTorrentByHash,
  restoreTorrent,
  updateTorrent,
  cacheTorrent,
  removeTorrentFromTorBox,
  resetCooldown,
  createTorrent,
  lookupImdb,
  listTorrentsForReview,
  TorrentDto,
} from "./api/torrents";
import { clearSecretKey, setSecretKey } from "./auth/secret-key";
import { theme } from "./theme";

vi.mock("./api/torrents", async () => {
  const actual =
    await vi.importActual<typeof import("./api/torrents")>("./api/torrents");

  return {
    ...actual,
    getFiles: vi.fn(),
    reprocessFiles: vi.fn(),
    updateFiles: vi.fn(),
    createTorrent: vi.fn(),
    getTorrentByHash: vi.fn(),
    lookupImdb: vi.fn(),
    listTorrentsForReview: vi.fn(),
    updateTorrent: vi.fn(),
    archiveTorrent: vi.fn(),
    restoreTorrent: vi.fn(),
    cacheTorrent: vi.fn(),
    resetCooldown: vi.fn(),
    removeTorrentFromTorBox: vi.fn(),
  };
});

const torrent: TorrentDto = {
  hash: "abcdefabcdefabcdefabcdefabcdefabcdefabcd",
  name: "Example.Movie.2026.1080p",
  size: 1500,
  seeders: 24,
  imdbCode: "tt1234567",
  updatedAt: new Date("2026-06-09T00:00:00.000Z"),
  lastCachedAt: new Date("2026-06-08T00:00:00.000Z"),
};

describe("App", () => {
  afterEach(() => {
    notifications.clean();
    notifications.cleanQueue();
    cleanup();
    document.body.innerHTML = "";
  });

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    vi.mocked(getFiles).mockReset().mockResolvedValue({ files: [], torrent });
    vi.mocked(updateFiles).mockReset();
    vi.mocked(reprocessFiles).mockReset();
    vi.mocked(getTorrentByHash).mockReset().mockResolvedValue(torrent);
    vi.mocked(restoreTorrent).mockReset();
    vi.mocked(updateTorrent).mockReset();
    vi.mocked(archiveTorrent).mockReset();
    vi.mocked(cacheTorrent).mockReset();
    vi.mocked(resetCooldown).mockReset();
    vi.mocked(removeTorrentFromTorBox).mockReset();
    vi.mocked(createTorrent).mockReset();
    vi.mocked(lookupImdb).mockReset();
    vi.mocked(listTorrentsForReview).mockReset();
  });

  test("shows the bundled portal version and its changelog from the header", async () => {
    const user = userEvent.setup();
    renderApp();
    const info = screen.getByRole("button", { name: "Portal version" });
    const version = versionFile.trim();
    expect(screen.queryByText(`Portal version ${version}`)).toBeNull();
    await user.hover(info);
    await screen.findByText(`Portal version ${version}`);
    expect(
      screen
        .getByRole("menuitem", { name: "View changelog" })
        .getAttribute("href"),
    ).toBe(
      `https://github.com/bongnv/streammate/blob/v${version}/CHANGELOG.md`,
    );
    await user.unhover(info);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    info.focus();
    await user.keyboard("{Enter}");
    await screen.findByText(`Portal version ${version}`);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  test("requires a saved secret key before showing torrent management", async () => {
    renderApp();

    expect(screen.getByRole("group", { name: "Admin access" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "IMDb lookup" })).toBeNull();

    await userEvent.type(screen.getByLabelText(/secret key/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { name: "IMDb lookup" })).toBeTruthy();
    expect(window.localStorage.getItem("streammate.secretKey")).toBe("secret");
    await userEvent.click(screen.getByRole("button", { name: "Clear key" }));
    expect(window.localStorage.getItem("streammate.secretKey")).toBeNull();
    expect(screen.getByRole("group", { name: "Admin access" })).toBeTruthy();
  });

  test("notifies the user when the browser blocks saving the key", async () => {
    renderApp();
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw new DOMException("Storage disabled", "SecurityError");
      });
    try {
      await userEvent.type(screen.getByLabelText(/secret key/i), "secret");
      await userEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(
        screen.getByText("Allow browser storage to save your key."),
      ).toBeTruthy();
    } finally {
      write.mockRestore();
    }
  });

  test("shows stored IMDb details and torrents only after a code is entered", async () => {
    setSecretKey("secret");
    const lastIndexedAt = new Date("2026-06-07T08:00:00Z");
    vi.mocked(lookupImdb).mockResolvedValue({
      imdbCode: torrent.imdbCode,
      details: {
        kind: "movie",
        title: "Example Movie",
        year: 2026,
        runtimeMinutes: 104,
      },
      lastIndexedAt,
      torrents: [torrent],
    });

    renderApp();
    expect(lookupImdb).not.toHaveBeenCalled();
    expect(listTorrentsForReview).not.toHaveBeenCalled();
    expect(screen.queryByRole("table")).toBeNull();

    const imdbSearch = screen.getByRole("search");
    await userEvent.type(
      within(imdbSearch).getByLabelText(/imdb code/i),
      "tt1234567",
    );
    await userEvent.click(
      within(imdbSearch).getByRole("button", { name: "Search" }),
    );

    expect(lookupImdb).toHaveBeenCalledWith("tt1234567");
    expect(
      await screen.findByRole("heading", { name: "Example Movie" }),
    ).toBeTruthy();
    expect(screen.getByText("Year: 2026")).toBeTruthy();
    expect(screen.getByText("Runtime: 104 min")).toBeTruthy();
    expect(
      screen.getByText(/Last indexed:/).querySelector("time")?.dateTime,
    ).toBe(lastIndexedAt.toISOString());
    expect(screen.getByText(torrent.name)).toBeTruthy();
    expect(screen.getByText("1.46 KB")).toBeTruthy();
    expect(screen.getByText("24")).toBeTruthy();
    expect(
      screen.getAllByRole("columnheader", { name: "Last cached" }),
    ).toHaveLength(1);
  });

  test("keeps a saved title visible when it has no torrents", async () => {
    setSecretKey("secret");
    vi.mocked(lookupImdb).mockResolvedValue({
      imdbCode: torrent.imdbCode,
      details: { kind: "series", title: "Stored series" },
      torrents: [],
    });
    renderApp();
    await userEvent.type(
      screen.getByLabelText("IMDb code"),
      torrent.imdbCode + "{enter}",
    );
    expect(
      await screen.findByRole("heading", { name: "Stored series" }),
    ).toBeTruthy();
    expect(screen.getByText("No torrents found.")).toBeTruthy();
    expect(screen.queryByText(/Last indexed:/)).toBeNull();
  });

  test("paginates large torrent result sets", async () => {
    setSecretKey("secret");
    const torrents = Array.from({ length: 26 }, (_, index) =>
      mockTorrent(index + 1),
    );
    mockImdb(torrents);

    renderApp();

    const imdbSearch = screen.getByRole("search");
    await userEvent.type(
      within(imdbSearch).getByLabelText(/imdb code/i),
      "tt1234567",
    );
    await userEvent.click(
      within(imdbSearch).getByRole("button", { name: "Search" }),
    );

    expect(await screen.findByText("Torrent 1")).toBeTruthy();
    expect(screen.getByText("1-25 of 26")).toBeTruthy();
    expect(screen.queryByText("Torrent 26")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "2" }));

    expect(await screen.findByText("Torrent 26")).toBeTruthy();
    expect(screen.getByText("26-26 of 26")).toBeTruthy();
    expect(screen.queryByText("Torrent 1")).toBeNull();
  });

  test("filters and sorts all IMDb results before pagination without another request", async () => {
    setSecretKey("secret");
    const torrents = Array.from({ length: 26 }, (_, i) => mockTorrent(i + 1));
    torrents[0].lastCachedAt = undefined;
    torrents[25].lastCachedAt = new Date("2026-06-09T00:00:00Z");
    mockImdb(torrents);
    renderApp();
    const search = within(screen.getByRole("search"));
    await userEvent.type(search.getByLabelText(/imdb code/i), "tt1234567");
    const submit = search.getByRole("button", { name: "Search" });
    await userEvent.click(submit);

    const filter = await screen.findByRole("searchbox", {
      name: "Filter by name",
    });
    const sort = screen.getByRole("button", { name: "Last cached" });
    const names = () =>
      screen.getAllByText(/^Torrent \d+$/).map((el) => el.textContent);
    expect(names()[0]).toBe("Torrent 1");
    await userEvent.click(screen.getByRole("button", { name: "2" }));
    await userEvent.click(sort);
    expect(names()[0]).toBe("Torrent 26");
    expect(screen.getByText("1-25 of 26")).toBeTruthy();
    expect(sort.closest("th")?.getAttribute("aria-sort")).toBe("descending");

    await userEvent.type(filter, "ENT 2");
    expect(names().slice(0, 3)).toEqual([
      "Torrent 26",
      "Torrent 2",
      "Torrent 20",
    ]);
    expect(screen.queryByRole("button", { name: "2" })).toBeNull();
    await userEvent.click(sort);
    expect(names().at(-1)).toBe("Torrent 26");
    expect(sort.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    await userEvent.type(filter, "x");
    expect(screen.getByText("No matching torrents.")).toBeTruthy();
    await userEvent.clear(filter);
    expect(names()[0]).toBe("Torrent 2");
    await userEvent.click(screen.getByRole("button", { name: "2" }));
    expect(names()).toEqual(["Torrent 1"]);
    await userEvent.type(filter, "26");
    expect(names()).toEqual(["Torrent 26"]);
    expect(lookupImdb).toHaveBeenCalledTimes(1);

    await userEvent.click(submit);
    expect(names()[0]).toBe("Torrent 1");
  });

  test("keeps search results visible when optional display fields are invalid", async () => {
    setSecretKey("secret");
    mockImdb([
      {
        ...torrent,
        updatedAt: undefined,
        lastCachedAt: undefined,
      },
    ]);

    renderApp();

    const imdbSearch = screen.getByRole("search");
    await userEvent.type(
      within(imdbSearch).getByLabelText(/imdb code/i),
      "tt1234567",
    );
    await userEvent.click(
      within(imdbSearch).getByRole("button", { name: "Search" }),
    );

    expect(await screen.findByText(torrent.name)).toBeTruthy();
  });

  test("creates torrents with human-readable size converted to bytes", async () => {
    setSecretKey("secret");
    vi.mocked(createTorrent).mockResolvedValue(torrent);

    renderApp();

    await userEvent.click(
      screen.getByRole("button", { name: "Create torrent" }),
    );
    const createTorrentForm = await screen.findByRole("dialog", {
      name: "Create torrent",
    });
    await userEvent.type(
      within(createTorrentForm).getByLabelText(/^hash/i),
      torrent.hash,
    );
    await userEvent.type(
      within(createTorrentForm).getByLabelText(/imdb code/i),
      torrent.imdbCode,
    );
    await userEvent.type(
      within(createTorrentForm).getByLabelText(/^name/i),
      torrent.name,
    );
    await userEvent.type(
      within(createTorrentForm).getByLabelText(/^size/i),
      "1.4GB",
    );
    await userEvent.clear(within(createTorrentForm).getByLabelText(/seeders/i));
    await userEvent.type(
      within(createTorrentForm).getByLabelText(/seeders/i),
      "24",
    );
    await userEvent.click(
      within(createTorrentForm).getByRole("button", { name: "Create" }),
    );

    expect(createTorrent).toHaveBeenCalledWith({
      hash: torrent.hash,
      name: torrent.name,
      size: Math.floor(1.4 * (1 << 30)),
      seeders: 24,
      imdbCode: torrent.imdbCode,
    });
  });

  test("archive keeps the title association and Restore updates the current list", async () => {
    await searchRows([torrent]);
    vi.mocked(archiveTorrent).mockResolvedValue({ ...torrent, archived: true });
    vi.mocked(restoreTorrent).mockResolvedValue(torrent);
    await rowAction("Archive");
    await confirm("Archive");
    expect(archiveTorrent).toHaveBeenCalledWith(torrent.hash);
    await userEvent.click(screen.getByText("Active"));
    expect(await screen.findByText("No matching torrents.")).toBeTruthy();
    await userEvent.click(screen.getByText("Clear filters"));
    await rowAction("Restore");
    await confirm("Restore");
    expect(restoreTorrent).toHaveBeenCalledWith(torrent.hash, undefined);
    expect(await screen.findByText(torrent.name)).toBeTruthy();
    expect(lookupImdb).toHaveBeenCalledTimes(1);
  });
  test("legacy archives require a real IMDb code to restore", async () => {
    await searchRows([{ ...torrent, imdbCode: "0", archived: true }], "0");
    vi.mocked(restoreTorrent).mockResolvedValue(torrent);
    await rowAction("Restore");
    await confirm("Restore");
    expect(restoreTorrent).not.toHaveBeenCalled();
    const modal = within(screen.getByRole("dialog"));
    await userEvent.type(modal.getByLabelText(/IMDb code/i), torrent.imdbCode);
    await confirm("Restore");
    expect(restoreTorrent).toHaveBeenCalledWith(torrent.hash, torrent.imdbCode);
    expect(await screen.findByText("No torrents found.")).toBeTruthy();
  });
  test("details reuse list data and editing without changing the rounded size preserves bytes", async () => {
    const original = { ...torrent, size: 2000000000 };
    await searchRows([original]);
    await userEvent.type(screen.getByLabelText("Filter by name"), "movie");
    await userEvent.click(screen.getByRole("link", { name: torrent.name }));
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    vi.mocked(updateTorrent).mockResolvedValue({
      ...original,
      name: "Movie renamed",
    });
    const name = within(await screen.findByRole("dialog")).getByLabelText(
      /name/i,
    );
    await userEvent.clear(name);
    await userEvent.type(name, "Movie renamed");
    await confirm("Save");
    expect(updateTorrent).toHaveBeenCalledWith(
      torrent.hash,
      expect.objectContaining({ size: original.size }),
    );
    await userEvent.click(
      await screen.findByRole("link", { name: "Back to results" }),
    );
    expect(await screen.findByText("Movie renamed")).toBeTruthy();
    expect(screen.getByDisplayValue("movie")).toBeTruthy();
    expect(getTorrentByHash).toHaveBeenCalledWith(torrent.hash);
  });
  test("opens the torrent details after editing from IMDb results", async () => {
    await searchRows([torrent]);
    const updated = { ...torrent, name: "Movie renamed" };
    vi.mocked(updateTorrent).mockResolvedValue(updated);
    vi.mocked(getFiles).mockResolvedValue({ files: [], torrent: updated });
    await rowAction("Edit");
    const name = within(screen.getByRole("dialog")).getByLabelText(/name/i);
    await userEvent.clear(name);
    await userEvent.type(name, updated.name);
    await confirm("Save");

    expect(
      await screen.findByRole("heading", { name: updated.name }),
    ).toBeTruthy();
    expect(window.location.hash).toBe(`#/hash/${torrent.hash}?from=imdb`);
    expect(getTorrentByHash).toHaveBeenCalledWith(torrent.hash);
    await userEvent.click(
      screen.getByRole("link", { name: "Back to results" }),
    );
    expect(
      await screen.findByRole("link", { name: updated.name }),
    ).toBeTruthy();
  });
  test("clicking a torrent IMDb ID opens its search in the portal", async () => {
    setSecretKey("secret");
    window.history.replaceState(null, "", `/#/hash/${torrent.hash}`);
    vi.mocked(getTorrentByHash).mockResolvedValue(torrent);
    mockImdb([torrent]);
    renderApp();

    const imdbLink = await screen.findByRole("link", {
      name: torrent.imdbCode,
    });
    expect(imdbLink.getAttribute("href")).toBe(`#/imdb/${torrent.imdbCode}`);
    expect(imdbLink.getAttribute("target")).toBeNull();
    expect(lookupImdb).not.toHaveBeenCalled();
    await userEvent.click(imdbLink);
    expect(
      await screen.findByRole("heading", { name: "IMDb lookup" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("link", { name: torrent.name }),
    ).toBeTruthy();
    expect(screen.getByDisplayValue(torrent.imdbCode)).toBeTruthy();
    expect(lookupImdb).toHaveBeenCalledTimes(1);
    expect(lookupImdb).toHaveBeenCalledWith(torrent.imdbCode);
  });

  test("an IMDb lookup link works on direct load", async () => {
    setSecretKey("secret");
    window.history.replaceState(null, "", `/#/imdb/${torrent.imdbCode}`);
    mockImdb([torrent]);
    renderApp();
    expect(
      await screen.findByRole("link", { name: torrent.name }),
    ).toBeTruthy();
    expect(lookupImdb).toHaveBeenCalledWith(torrent.imdbCode);
  });

  test("a direct link can retry a failure and invalid credentials return to login", async () => {
    setSecretKey("secret");
    window.history.replaceState(null, "", `/#/torrents/${torrent.hash}`);
    vi.mocked(getTorrentByHash)
      .mockRejectedValueOnce(new ApiError(500, "Temporarily unavailable"))
      .mockImplementationOnce(async () => {
        clearSecretKey();
        throw new ApiAuthenticationError(401, "Key expired");
      });
    renderApp();
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("group", { name: "Admin access" }),
    ).toBeTruthy();
    expect(getTorrentByHash).toHaveBeenCalledWith(torrent.hash);
  });

  test("caches a typed hash in TorBox", async () => {
    setSecretKey("secret");
    vi.mocked(cacheTorrent).mockResolvedValue({
      hash: torrent.hash,
      torrentId: 42,
      name: torrent.name,
      size: torrent.size,
      downloadState: "downloading",
      downloadFinished: false,
      downloadPresent: false,
      alreadyAdded: false,
    });

    renderApp();
    await userEvent.click(screen.getByRole("link", { name: "Hash" }));

    vi.mocked(getTorrentByHash).mockRejectedValue(
      new ApiError(404, "Torrent not found"),
    );
    await userEvent.type(
      screen.getByLabelText(/torrent hash/i),
      torrent.hash + "{enter}",
    );
    await userEvent.click(await screen.findByRole("button", { name: "Cache" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Create torrent" }),
    );
    expect(await screen.findByDisplayValue(torrent.hash)).toBeTruthy();
    await waitFor(() =>
      expect(cacheTorrent).toHaveBeenCalledWith(torrent.hash),
    );
  });

  test("offers only one cache action and confirms removal from the torrent header", async () => {
    vi.mocked(getTorrentByHash).mockResolvedValue({
      ...torrent,
      inTorBox: true,
    });
    vi.mocked(removeTorrentFromTorBox)
      .mockRejectedValueOnce(
        new ApiError(502, "Could not remove torrent from TorBox"),
      )
      .mockResolvedValueOnce(undefined);
    vi.mocked(cacheTorrent).mockResolvedValue({
      hash: torrent.hash,
      torrentId: 7,
      name: torrent.name,
      size: torrent.size,
      downloadState: "downloading",
      downloadFinished: false,
      downloadPresent: false,
      alreadyAdded: false,
    });
    await searchRows([torrent]);
    await userEvent.click(screen.getByRole("link", { name: torrent.name }));
    const remove = await screen.findByRole("button", {
      name: "Remove from TorBox",
    });
    expect(screen.queryByRole("button", { name: "Cache" })).toBeNull();
    await userEvent.click(remove);
    expect(removeTorrentFromTorBox).not.toHaveBeenCalled();
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(removeTorrentFromTorBox).not.toHaveBeenCalled();
    await userEvent.click(remove);
    await confirm("Remove from TorBox");
    expect(
      await screen.findByText("Could not remove torrent from TorBox"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cache" })).toBeNull();
    await confirm("Remove from TorBox");
    const cache = await screen.findByRole("button", {
      name: "Cache",
    });
    expect(removeTorrentFromTorBox).toHaveBeenCalledTimes(2);
    expect(removeTorrentFromTorBox).toHaveBeenLastCalledWith(torrent.hash);
    expect(
      screen.queryByRole("button", { name: "Remove from TorBox" }),
    ).toBeNull();
    await userEvent.click(cache);
    expect(
      await screen.findByRole("button", { name: "Remove from TorBox" }),
    ).toBeTruthy();
    expect(cacheTorrent).toHaveBeenCalledWith(torrent.hash);
  });

  test("shows details without cache actions when TorBox status is unknown", async () => {
    setSecretKey("secret");
    window.history.replaceState(null, "", `/#/hash/${torrent.hash}`);
    renderApp();
    expect(
      await screen.findByRole("heading", { name: torrent.name }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cache" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Remove from TorBox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /check torbox status/i }),
    ).toBeNull();
  });

  test("shows zero seeders on the torrent details page", async () => {
    setSecretKey("secret");
    const row = { ...torrent, seeders: 0 };
    window.history.replaceState(null, "", `/#/hash/${row.hash}`);
    vi.mocked(getTorrentByHash).mockResolvedValue(row);
    vi.mocked(getFiles).mockResolvedValue({ files: [], torrent: row });
    renderApp();

    const label = await screen.findByText("Seeders");
    expect(label.nextElementSibling?.textContent).toBe("0");
  });

  test("reprocesses all review files and reports counts without a cache request", async () => {
    setSecretKey("secret");
    window.history.replaceState(null, "", `/#/hash/${torrent.hash}`);
    vi.mocked(getTorrentByHash).mockResolvedValue(torrent);
    const file = {
      id: 1,
      path: "Show.S01E02.mkv",
      size: 200000000,
      imdbCode: null,
      season: null,
      episode: null,
      fallback: true,
      lookupPending: false,
      unsupported: false,
      canRetry: false,
    };
    vi.mocked(getFiles).mockResolvedValue({ torrent, files: [file] });
    vi.mocked(reprocessFiles).mockResolvedValue({
      torrent,
      files: [
        {
          ...file,
          imdbCode: torrent.imdbCode,
          season: 1,
          episode: 2,
          fallback: false,
        },
      ],
      report: { assigned: 1, queued: 0, needsReview: 0 },
    });
    renderApp();
    expect(
      (
        await screen.findByRole<HTMLInputElement>("radio", {
          name: "All files (1)",
        })
      ).checked,
    ).toBe(true);
    await userEvent.click(
      screen.getByRole("button", { name: "Reprocess files" }),
    );
    expect(
      await screen.findByText("1 assigned, 0 queued, 0 still in Review."),
    ).toBeTruthy();
    expect(screen.getByText(`${torrent.imdbCode} · S1 E2`)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Reprocess files" }),
    ).toBeNull();
    expect(reprocessFiles).toHaveBeenCalledWith(torrent.hash);
    expect(cacheTorrent).not.toHaveBeenCalled();
  });

  test("opens the review filter from the queue and updates it after a file edit", async () => {
    setSecretKey("secret");
    const row = { ...torrent, fallbackCount: 1 };
    const file = {
      id: 7,
      path: "Video.mkv",
      size: 800000000,
      imdbCode: null,
      season: null,
      episode: null,
      lookupPending: false,
      unsupported: false,
      fallback: true,
    };
    const pending = {
      ...file,
      id: 8,
      path: "Other.mkv",
      fallback: false,
      lookupPending: true,
    };
    vi.mocked(listTorrentsForReview).mockResolvedValue([row]);
    vi.mocked(getFiles).mockResolvedValue({
      torrent: row,
      files: [file, pending],
    });
    vi.mocked(updateFiles).mockResolvedValue({
      torrent,
      files: [
        { ...file, imdbCode: torrent.imdbCode, fallback: false },
        pending,
      ],
    });
    renderApp();
    await userEvent.click(screen.getByRole("link", { name: "Review" }));
    await screen.findByText("1 file needs review");
    expect(lookupImdb).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("link", { name: torrent.name }));
    const filter = within(
      await screen.findByRole("radiogroup", { name: "Filter files" }),
    );
    const review = filter.getByRole<HTMLInputElement>("radio", {
      name: "Needs review (1)",
    });
    const all = filter.getByRole<HTMLInputElement>("radio", {
      name: "All files (2)",
    });
    expect(review.checked).toBe(true);
    expect(screen.queryByText(pending.path)).toBeNull();
    expect(screen.getByText("Unassigned")).toBeTruthy();
    await userEvent.click(all);
    expect(screen.getByText(pending.path)).toBeTruthy();
    await userEvent.click(review);
    expect(screen.queryByText(pending.path)).toBeNull();
    expect(getFiles).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("checkbox", { name: "Select Video.mkv" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Apply .* to/ })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Edit Video.mkv" }),
    );
    await userEvent.type(
      screen.getByLabelText("File IMDb ID"),
      torrent.imdbCode,
    );
    await confirm("Save file");
    expect(updateFiles).toHaveBeenCalledWith(torrent.hash, {
      ids: [7],
      imdbCode: torrent.imdbCode,
      season: null,
      episode: null,
    });
    const showAll = await screen.findByRole("button", {
      name: "Show all files",
    });
    expect(
      filter.getByRole<HTMLInputElement>("radio", { name: "Needs review (0)" })
        .checked,
    ).toBe(true);
    expect(screen.getByText("No files need review.")).toBeTruthy();
    expect(screen.queryByText(file.path)).toBeNull();
    await userEvent.click(showAll);
    expect(all.checked).toBe(true);
    expect(screen.getByText(file.path)).toBeTruthy();
    expect(screen.getByText(pending.path)).toBeTruthy();
    await userEvent.click(
      screen.getByRole("link", { name: "Back to results" }),
    );
    await screen.findByText("No files need review.");
  });

  test("edits one file and keeps the torrent under its mapped IMDb ID", async () => {
    const movie = {
      id: 1,
      path: "Film.mkv",
      size: 800000000,
      imdbCode: null,
      season: null,
      episode: null,
      lookupPending: true,
      unsupported: false,
    };
    const combined = {
      ...movie,
      id: 2,
      path: "Show.S01E01E02.mkv",
      lookupPending: false,
      unsupported: true,
    };
    const code = "tt0002345";
    vi.mocked(getFiles).mockResolvedValue({
      torrent,
      files: [movie, combined],
    });
    vi.mocked(updateFiles).mockResolvedValue({
      torrent: { ...torrent, relatedImdbCodes: [code] },
      files: [
        {
          ...movie,
          imdbCode: code,
          lookupPending: false,
          season: 1,
          episode: 3,
        },
        combined,
      ],
    });
    await searchRows([torrent], code);
    await userEvent.click(screen.getByRole("link", { name: torrent.name }));
    expect(await screen.findByText("Matching movie")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Edit Show/ })).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Edit Film.mkv" }),
    );
    await userEvent.type(screen.getByLabelText("File IMDb ID"), code);
    await userEvent.type(screen.getByLabelText("Season"), "1");
    await confirm("Save file");
    expect(updateFiles).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Episode"), "3");
    await confirm("Save file");
    expect(await screen.findByText(`${code} · S1 E3`)).toBeTruthy();
    expect(updateFiles).toHaveBeenCalledWith(torrent.hash, {
      ids: [1],
      imdbCode: code,
      season: 1,
      episode: 3,
    });
    await userEvent.click(
      screen.getByRole("link", { name: "Back to results" }),
    );
    expect(
      await screen.findByRole("link", { name: torrent.name }),
    ).toBeTruthy();
  });

  test("retries every eligible movie in the torrent", async () => {
    const file = {
      id: 7,
      path: "1. Film (2012).mkv",
      size: 800000000,
      imdbCode: null,
      season: null,
      episode: null,
      lookupPending: false,
      unsupported: false,
      canRetry: true,
    };
    const other = { ...file, id: 8, path: "2. Sequel (2013).mkv" };
    const extra = {
      ...file,
      id: 9,
      path: "Extras/Clip.mkv",
      canRetry: false,
    };
    const assigned = {
      ...file,
      id: 10,
      path: "3. Finale (2014).mkv",
      imdbCode: "tt0005555",
      canRetry: false,
    };
    vi.mocked(getFiles)
      .mockResolvedValueOnce({
        torrent,
        files: [file, other, extra, assigned],
      })
      .mockResolvedValue({
        torrent,
        files: [
          { ...file, canRetry: false, imdbCode: "tt0903624" },
          other,
          extra,
          assigned,
        ],
      });
    vi.mocked(updateFiles).mockResolvedValue({
      torrent,
      files: [
        { ...file, lookupPending: true, canRetry: false },
        { ...other, lookupPending: true, canRetry: false },
        extra,
        assigned,
      ],
    });
    await searchRows([torrent]);
    await userEvent.click(screen.getByRole("link", { name: torrent.name }));
    const retry = { name: "Retry TMDB matching" };
    await userEvent.click(await screen.findByRole("button", retry));
    expect(updateFiles).toHaveBeenCalledWith(torrent.hash, {
      ids: [7, 8],
      retryMatching: true,
    });
    expect(await screen.findAllByText("Matching movie")).toHaveLength(2);
    expect(screen.queryByRole("button", retry)).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh files" }),
    );
    await screen.findByText("tt0903624");
    expect(screen.getByRole("button", retry)).toBeTruthy();
    expect(updateFiles).toHaveBeenCalledTimes(1);
  });

  test("resets cooldown from the row and detail without requesting a download", async () => {
    vi.mocked(resetCooldown).mockResolvedValue(torrent);
    await searchRows([torrent]);
    await rowAction("Reset cooldown");
    await screen.findByText(/Cooldown reset/);
    expect(resetCooldown).toHaveBeenCalledWith(torrent.hash);
    await userEvent.click(screen.getByRole("link", { name: torrent.name }));
    const reset = await screen.findByRole("button", { name: "Reset cooldown" });
    await userEvent.click(reset);
    await waitFor(() => expect(resetCooldown).toHaveBeenCalledTimes(2));
    expect(resetCooldown).toHaveBeenLastCalledWith(torrent.hash);
    expect(cacheTorrent).not.toHaveBeenCalled();
  });

  test.each(["IMDb", "Review"])(
    "keeps TorBox cache actions out of the %s row menu",
    async (page) => {
      if (page === "IMDb") {
        await searchRows([torrent]);
      } else {
        setSecretKey("secret");
        vi.mocked(listTorrentsForReview).mockResolvedValue([
          { ...torrent, fallbackCount: 1 },
        ]);
        window.history.replaceState(null, "", "/#/review");
        renderApp();
      }

      await userEvent.click(
        await screen.findByRole("button", {
          name: `Actions for ${torrent.name}`,
        }),
      );
      const menu = within(await screen.findByRole("menu"));
      expect(menu.queryByRole("menuitem", { name: "Cache" })).toBeNull();
      expect(
        menu.queryByRole("menuitem", { name: "Remove from TorBox" }),
      ).toBeNull();
      expect(
        menu.getByRole("menuitem", { name: "Reset cooldown" }),
      ).toBeTruthy();
      expect(menu.getByRole("menuitem", { name: "View details" })).toBeTruthy();
      expect(getTorrentByHash).not.toHaveBeenCalled();
    },
  );
});

function renderApp() {
  return render(
    <MantineProvider env="test" theme={theme} defaultColorScheme="light">
      <Notifications />
      <App />
    </MantineProvider>,
  );
}

function mockTorrent(index: number): TorrentDto {
  return {
    ...torrent,
    hash: index.toString(16).padStart(40, "0"),
    name: `Torrent ${index}`,
    seeders: 100 - index,
  };
}

function mockImdb(torrents: TorrentDto[], imdbCode = torrent.imdbCode) {
  vi.mocked(lookupImdb).mockResolvedValue({ imdbCode, torrents });
}

async function searchRows(rows: TorrentDto[], code = torrent.imdbCode) {
  setSecretKey("secret");
  mockImdb(rows, code);
  renderApp();
  await userEvent.type(screen.getByLabelText(/IMDb code/i), code + "{enter}");
  await screen.findByRole("table");
}
async function rowAction(name: string) {
  await userEvent.click(screen.getByRole("button", { name: /Actions for/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name }));
}
async function confirm(name: string) {
  await userEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name }),
  );
}
