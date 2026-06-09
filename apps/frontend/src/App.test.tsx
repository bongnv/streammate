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
import { App } from "./App";
import {
  archiveTorrent,
  cacheTorrent,
  createTorrent,
  listTorrentsByImdbCode,
  TorrentDto,
} from "./api/torrents";
import { setSecretKey } from "./auth/session-key";
import { theme } from "./theme";

vi.mock("./api/torrents", async () => {
  const actual =
    await vi.importActual<typeof import("./api/torrents")>("./api/torrents");

  return {
    ...actual,
    createTorrent: vi.fn(),
    getTorrentByHash: vi.fn(),
    listTorrentsByImdbCode: vi.fn(),
    updateTorrent: vi.fn(),
    archiveTorrent: vi.fn(),
    cacheTorrent: vi.fn(),
  };
});

const torrent: TorrentDto = {
  hash: "abcdefabcdefabcdefabcdefabcdefabcdefabcd",
  name: "Example.Movie.2026.1080p",
  size: 1500,
  seeders: 24,
  imdbCode: "tt1234567",
  updatedAt: "2026-06-09T00:00:00.000Z",
  lastCachedAt: "2026-06-08T00:00:00.000Z",
};

describe("App", () => {
  afterEach(() => {
    notifications.clean();
    notifications.cleanQueue();
    cleanup();
    document.body.innerHTML = "";
  });

  beforeEach(() => {
    window.sessionStorage.clear();
    vi.mocked(archiveTorrent).mockReset();
    vi.mocked(cacheTorrent).mockReset();
    vi.mocked(createTorrent).mockReset();
    vi.mocked(listTorrentsByImdbCode).mockReset();
  });

  test("requires a session secret key before showing torrent management", async () => {
    renderApp();

    expect(screen.getByRole("group", { name: "Admin access" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Torrents" })).toBeNull();

    await userEvent.type(screen.getByLabelText(/secret key/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("heading", { name: "Torrents" })).toBeTruthy();
    expect(window.sessionStorage.getItem("streammate.secretKey")).toBe(
      "secret",
    );
  });

  test("searches by IMDb code and renders torrent rows", async () => {
    setSecretKey("secret");
    vi.mocked(listTorrentsByImdbCode).mockResolvedValue([torrent]);

    renderApp();

    const imdbSearch = screen.getByRole("group", { name: "Search by IMDb" });
    await userEvent.type(
      within(imdbSearch).getByLabelText(/imdb code/i),
      "tt1234567",
    );
    await userEvent.click(
      within(imdbSearch).getByRole("button", { name: "Search" }),
    );

    expect(listTorrentsByImdbCode).toHaveBeenCalledWith("tt1234567");
    expect(await screen.findByText(torrent.name)).toBeTruthy();
    expect(screen.getByText("1.46 KB")).toBeTruthy();
    expect(screen.getByText("24")).toBeTruthy();
    expect(
      screen.getAllByRole("columnheader", { name: "Last cached" }),
    ).toHaveLength(1);
  });

  test("paginates large torrent result sets", async () => {
    setSecretKey("secret");
    const torrents = Array.from({ length: 26 }, (_, index) =>
      mockTorrent(index + 1),
    );
    vi.mocked(listTorrentsByImdbCode).mockResolvedValue(torrents);

    renderApp();

    const imdbSearch = screen.getByRole("group", { name: "Search by IMDb" });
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

  test("keeps search results visible when optional display fields are invalid", async () => {
    setSecretKey("secret");
    vi.mocked(listTorrentsByImdbCode).mockResolvedValue([
      {
        ...torrent,
        size: Number.NaN,
        updatedAt: "not-a-date",
        lastCachedAt: "not-a-date",
      },
    ]);

    renderApp();

    const imdbSearch = screen.getByRole("group", { name: "Search by IMDb" });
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

    await userEvent.click(screen.getByRole("tab", { name: "Create" }));
    const createTorrentForm = screen.getByRole("group", {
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

  test("archives torrents from search results", async () => {
    setSecretKey("secret");
    vi.mocked(listTorrentsByImdbCode).mockResolvedValue([torrent]);
    vi.mocked(archiveTorrent).mockResolvedValue({
      ...torrent,
      imdbCode: "0",
      archived: true,
    });

    renderApp();

    const imdbSearch = screen.getByRole("group", { name: "Search by IMDb" });
    await userEvent.type(
      within(imdbSearch).getByLabelText(/imdb code/i),
      "tt1234567",
    );
    await userEvent.click(
      within(imdbSearch).getByRole("button", { name: "Search" }),
    );

    const row = (await screen.findByText(torrent.name)).closest("tr");
    if (!row) {
      throw new Error("Torrent row was not rendered");
    }
    await userEvent.click(within(row).getByRole("button", { name: "Archive" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Archive torrent",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Archive" }),
    );

    expect(archiveTorrent).toHaveBeenCalledWith(torrent.hash);
    await waitFor(() => expect(screen.queryByText(torrent.name)).toBeNull());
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

    const hashSearch = screen.getByRole("group", { name: "Search by hash" });
    await userEvent.type(
      within(hashSearch).getByLabelText(/torrent hash/i),
      torrent.hash,
    );
    await userEvent.click(
      within(hashSearch).getByRole("button", { name: "Cache" }),
    );

    await waitFor(() =>
      expect(cacheTorrent).toHaveBeenCalledWith(torrent.hash),
    );
  });

  test("caches torrents from search result rows", async () => {
    setSecretKey("secret");
    vi.mocked(listTorrentsByImdbCode).mockResolvedValue([torrent]);
    vi.mocked(cacheTorrent).mockResolvedValue({
      hash: torrent.hash,
      torrentId: 42,
      name: torrent.name,
      size: torrent.size,
      downloadState: "cached",
      downloadFinished: true,
      downloadPresent: true,
      alreadyAdded: true,
    });

    renderApp();

    const imdbSearch = screen.getByRole("group", { name: "Search by IMDb" });
    await userEvent.type(
      within(imdbSearch).getByLabelText(/imdb code/i),
      "tt1234567",
    );
    await userEvent.click(
      within(imdbSearch).getByRole("button", { name: "Search" }),
    );

    const row = (await screen.findByText(torrent.name)).closest("tr");
    if (!row) {
      throw new Error("Torrent row was not rendered");
    }
    await userEvent.click(within(row).getByRole("button", { name: "Cache" }));

    await waitFor(() =>
      expect(cacheTorrent).toHaveBeenCalledWith(torrent.hash),
    );
  });
});

function renderApp() {
  return render(
    <MantineProvider theme={theme} defaultColorScheme="light">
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
