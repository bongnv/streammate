import { useEffect, useState } from "react";
import { notifications } from "@mantine/notifications";
import { ApiError } from "./api/errors";
import {
  cacheTorrent,
  removeTorrentFromTorBox,
  resetCooldown,
  type CacheTorrentResult,
  getTorrentByHash,
  lookupImdb,
  listTorrentsForReview,
  type ImdbLookup,
  type TorrentDto,
} from "./api/torrents";
import { detailUrl, imdbUrl, usePortalRoute } from "./portal-route";
import {
  canonicalImdb,
  defaults,
  isHash,
  isImdb,
} from "./utils/torrent-results";

type Dialog =
  | { type: "create"; hash?: string }
  | { type: "archive" | "edit" | "remove"; torrent: TorrentDto };
type Review = { rows: TorrentDto[] } | { error: string };
type Lookup = {
  hash: string;
  row?: TorrentDto;
  inTorBox?: boolean;
  error?: string;
};
type ImdbSearch = { code: string } & (
  | { result: ImdbLookup }
  | { error: string }
);
type CacheAction = "cache" | "reset" | "remove";
export type Actions = {
  runCacheAction: (hash: string, action: CacheAction) => void;
  busy: CacheAction | null;
  open: (dialog: Dialog) => void;
};
function reconcile(rows: TorrentDto[], saved: TorrentDto, matches: boolean) {
  const next = rows.filter((row) => row.hash !== saved.hash);
  if (matches) {
    const index = rows.findIndex((row) => row.hash === saved.hash);
    next.splice(index < 0 ? 0 : index, 0, saved);
  }
  return next;
}

export function usePortal(onError: (error: unknown) => string) {
  const route = usePortalRoute();
  const { page } = route;
  const { hash, from } = route.page === "hash" ? route : {};
  const imdbCode = route.page === "imdb" ? route.imdbCode : undefined;
  const [imdbQuery, setImdbQuery] = useState(imdbCode ?? "");
  const [imdbSearch, setImdbSearch] = useState<ImdbSearch | null>(null);
  const [imdbOptions, setImdbOptions] = useState(defaults);
  const [imdbValidation, setImdbValidation] = useState("");
  const [imdbRefresh, refreshImdb] = useState(0);
  const savedImdbResult =
    imdbSearch && "result" in imdbSearch ? imdbSearch.result : null;
  const currentImdbSearch =
    !imdbCode || imdbSearch?.code === imdbCode ? imdbSearch : null;
  const searchingImdb = Boolean(imdbCode && !currentImdbSearch);
  const [hashQuery, setHashQuery] = useState("");
  const [hashError, setHashError] = useState("");
  const [review, setReview] = useState<Review | null>(null);
  const [reviewOptions, setReviewOptions] = useState(defaults);
  const [busy, setBusy] = useState<CacheAction | null>(null);
  const [dialog, open] = useState<Dialog | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [lookupAttempt, retryLookup] = useState(0);
  const reviewRows = review && "rows" in review ? review.rows : undefined;
  const sourceRows =
    from === "imdb"
      ? savedImdbResult?.torrents
      : from === "review"
        ? reviewRows
        : undefined;
  const listed = sourceRows?.find((row) => row.hash === hash);
  const currentLookup = lookup?.hash === hash ? lookup : null;
  const detail = listed
    ? { hash: listed.hash, row: listed, inTorBox: currentLookup?.inTorBox }
    : currentLookup;
  useEffect(() => {
    open(null);
    setLookup(null);
  }, [page, hash, from]);
  useEffect(() => {
    if (!hash) return;
    let cancelled = false;
    getTorrentByHash(hash)
      .then(({ inTorBox, ...row }) => {
        if (!cancelled) setLookup({ hash, row, inTorBox });
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setLookup({ hash });
        else setLookup({ hash, error: onError(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [hash, from, lookupAttempt, onError]);
  useEffect(() => {
    if (page !== "review" || review) return;
    let cancelled = false;
    listTorrentsForReview().then(
      (rows) => {
        if (!cancelled) setReview({ rows });
      },
      (e: unknown) => {
        if (!cancelled) setReview({ error: onError(e) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [page, review, onError]);

  useEffect(() => {
    if (!imdbCode) return;
    let cancelled = false;
    setImdbQuery(imdbCode);
    setImdbValidation("");
    lookupImdb(imdbCode).then(
      (result) => {
        if (cancelled) return;
        setImdbSearch({ code: imdbCode, result });
        setImdbOptions(defaults);
      },
      (error: unknown) => {
        if (!cancelled)
          setImdbSearch({ code: imdbCode, error: onError(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [imdbCode, imdbRefresh, onError]);

  function searchImdb() {
    if (searchingImdb) return;
    const value = imdbQuery.trim().toLowerCase();
    if (!isImdb(value)) {
      setImdbValidation("Enter an IMDb code or 0 for legacy archives.");
      return;
    }
    const code = canonicalImdb(value);
    setImdbValidation("");
    setImdbSearch(null);
    if (code === imdbCode) refreshImdb((current) => current + 1);
    else window.location.hash = imdbUrl(code);
  }

  function searchHash() {
    const value = hashQuery.trim().toLowerCase();
    if (!isHash(value)) {
      setHashError("Enter a 40 character torrent hash.");
      return;
    }
    setHashError("");
    window.location.hash = detailUrl(value);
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
      } else if (action === "remove") {
        await removeTorrentFromTorBox(hash);
        setLookup((current) =>
          current?.hash === hash ? { ...current, inTorBox: false } : current,
        );
        open((current) =>
          current?.type === "remove" && current.torrent.hash === hash
            ? null
            : current,
        );
        notifications.show({
          color: "teal",
          message: "Torrent removed from TorBox",
        });
      } else {
        const result = await cacheTorrent(hash);
        setLookup((current) =>
          current?.hash === hash ? { ...current, inTorBox: true } : current,
        );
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
    setImdbSearch((current) => {
      if (!current || !("result" in current)) return current;
      const { result } = current;
      return {
        ...current,
        result: {
          ...result,
          torrents: reconcile(
            result.torrents,
            saved,
            saved.imdbCode === result.imdbCode ||
              saved.relatedImdbCodes?.includes(result.imdbCode) === true,
          ),
        },
      };
    });
    setReview((current) =>
      current && "rows" in current
        ? { rows: reconcile(current.rows, saved, Boolean(saved.fallbackCount)) }
        : current,
    );
    if (saved.hash === hash) {
      setLookup((current) => ({
        hash,
        row: saved,
        inTorBox: current?.hash === hash ? current.inTorBox : undefined,
      }));
    }
    open(null);
  }
  function onEdited(saved: TorrentDto) {
    onSaved(saved);
    if (page !== "hash") window.location.hash = detailUrl(saved.hash, page);
  }
  return {
    page,
    imdb: {
      query: imdbQuery,
      setQuery: setImdbQuery,
      search: searchImdb,
      result:
        currentImdbSearch && "result" in currentImdbSearch
          ? currentImdbSearch.result
          : null,
      error:
        imdbValidation ||
        (currentImdbSearch && "error" in currentImdbSearch
          ? currentImdbSearch.error
          : ""),
      loading: searchingImdb,
      options: imdbOptions,
      setOptions: setImdbOptions,
    },
    torrent: {
      query: hashQuery,
      setQuery: setHashQuery,
      search: searchHash,
      error: hashError,
      hash,
      from,
      detail,
      retry: () => {
        setLookup(null);
        retryLookup((attempt) => attempt + 1);
      },
    },
    review: {
      rows: reviewRows,
      error: review && "error" in review ? review.error : undefined,
      loading: !review,
      reload: () => setReview(null),
      options: reviewOptions,
      setOptions: setReviewOptions,
    },
    dialog,
    actions: { open, runCacheAction, busy },
    saveProps: { onSaved, onClose: () => open(null), onError },
    onEdited,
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
