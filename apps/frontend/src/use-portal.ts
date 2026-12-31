import { useEffect, useState, useSyncExternalStore } from "react";
import { notifications } from "@mantine/notifications";
import { ApiError } from "./api/errors";
import {
  cacheTorrent,
  resetCooldown,
  type CacheTorrentResult,
  getTorrentByHash,
  listTorrentsByImdbCode,
  listTorrentsForReview,
  type TorrentDto,
} from "./api/torrents";
import {
  canonicalImdb,
  defaults,
  isHash,
  isImdb,
} from "./utils/torrent-results";

type Dialog =
  | { type: "create"; hash?: string }
  | { type: "archive" | "edit"; torrent: TorrentDto };
type Results = { imdbCode?: string; rows: TorrentDto[] };
type Lookup = { hash: string; row?: TorrentDto; error?: string };
type CacheAction = "cache" | "reset";
export type Actions = {
  runCacheAction: (hash: string, action: CacheAction) => void;
  busy: CacheAction | null;
  open: (dialog: Dialog) => void;
};
export const listUrl = "#/torrents";
export const detailUrl = (hash: string) => `${listUrl}/${hash}`;
function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}
function route() {
  return window.location.hash
    .match(/^#\/torrents\/([0-9a-f]{40})$/i)?.[1]
    .toLowerCase();
}

function reconcile(results: Results | null, saved: TorrentDto) {
  if (!results) return null;
  const rows = results.rows.filter((row) => row.hash !== saved.hash);
  if (
    results.imdbCode === undefined
      ? saved.fallbackCount
      : saved.imdbCode === results.imdbCode ||
        saved.relatedImdbCodes?.includes(results.imdbCode)
  ) {
    const index = results.rows.findIndex((row) => row.hash === saved.hash);
    rows.splice(index < 0 ? 0 : index, 0, saved);
  }
  return { ...results, rows };
}

export function usePortal(onError: (error: unknown) => string) {
  const hash = useSyncExternalStore(subscribe, route);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [options, setOptions] = useState(defaults);
  const [searchError, setSearchError] = useState("");
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState<CacheAction | null>(null);
  const [dialog, open] = useState<Dialog | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const listed = hash
    ? results?.rows.find((row) => row.hash === hash)
    : undefined;
  const detail = listed
    ? { hash: listed.hash, row: listed }
    : lookup?.hash === hash
      ? lookup
      : null;
  useEffect(() => {
    open(null);
    setLookup(null);
  }, [hash]);
  useEffect(() => {
    if (!hash || listed || lookup?.hash === hash) return;
    let cancelled = false;
    getTorrentByHash(hash)
      .then((row) => {
        if (!cancelled) setLookup({ hash, row });
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setLookup({ hash });
        else setLookup({ hash, error: onError(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [hash, listed, lookup, onError]);
  async function search() {
    const value = query.trim().toLowerCase();
    setSearchError("");
    if (isHash(value)) {
      setQuery(results?.imdbCode ?? "");
      window.location.hash = detailUrl(value);
      return;
    }
    if (!isImdb(value)) {
      setSearchError(
        "Enter an IMDb code, 0 for legacy archives, or a 40 character torrent hash.",
      );
      return;
    }
    await loadResults(canonicalImdb(value));
  }
  async function loadResults(imdbCode?: string) {
    setSearchError("");
    setSearching(true);
    setResults(null);
    try {
      const rows = imdbCode
        ? await listTorrentsByImdbCode(imdbCode)
        : await listTorrentsForReview();
      if (!imdbCode) setQuery("");
      setResults({ rows, imdbCode });
      setOptions(defaults);
    } catch (e) {
      setSearchError(onError(e));
    } finally {
      setSearching(false);
    }
  }
  async function runCacheAction(hash: string, action: CacheAction) {
    setBusy(action);
    try {
      if (action === "reset") {
        await resetCooldown(hash);
        notifications.show({
          color: "teal",
          message:
            "Cooldown reset. Streammate can check this torrent on the next stream request.",
        });
      } else {
        const result = await cacheTorrent(hash);
        notifications.show({
          color: "teal",
          message: getCacheSuccessMessage(result),
        });
      }
    } catch (e) {
      notifications.show({ color: "red", message: onError(e) });
    } finally {
      setBusy(null);
    }
  }
  function onSaved(saved: TorrentDto) {
    setResults((current) => reconcile(current, saved));
    if (saved.hash === hash) setLookup({ hash, row: saved });
    open(null);
  }
  return {
    query,
    setQuery,
    search,
    review: () => loadResults(),
    searching,
    searchError,
    results,
    options,
    setOptions,
    hash,
    detail,
    retry: () => setLookup(null),
    dialog,
    actions: { open, runCacheAction, busy },
    saveProps: { onSaved, onClose: () => open(null), onError },
  };
}
function getCacheSuccessMessage(result: CacheTorrentResult): string {
  if (result.downloadFinished && result.downloadPresent) {
    return result.alreadyAdded
      ? "Torrent is already downloaded in TorBox"
      : "Torrent cached in TorBox";
  }

  return result.alreadyAdded
    ? `Torrent is already in TorBox (${formatDownloadState(result.downloadState)})`
    : "Torrent sent to TorBox";
}

function formatDownloadState(downloadState: string): string {
  return downloadState.trim() || "downloading";
}
