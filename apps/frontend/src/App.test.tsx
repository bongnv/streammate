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
  };
});

const torrent: TorrentDto = {
  hash: "abcdefabcdefabcdefabcdefabcdefabcdefabcd",
  name: "Example.Movie.2026.1080p",
  size: 1500,
  seeders: 24,
  imdbCode: "tt1234567",
  updatedAt: "2026-06-09T00:00:00.000Z",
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
  });

  test("keeps search results visible when optional display fields are invalid", async () => {
    setSecretKey("secret");
    vi.mocked(listTorrentsByImdbCode).mockResolvedValue([
      { ...torrent, size: Number.NaN, updatedAt: "not-a-date" },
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
});

function renderApp() {
  return render(
    <MantineProvider theme={theme} defaultColorScheme="light">
      <Notifications />
      <App />
    </MantineProvider>,
  );
}
