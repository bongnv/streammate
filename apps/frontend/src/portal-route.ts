import { useSyncExternalStore } from "react";

export const pageUrls = {
  imdb: "#/imdb",
  hash: "#/hash",
  review: "#/review",
} as const;

export type ListPage = "imdb" | "review";
type PortalRoute =
  | { page: ListPage }
  | { page: "hash"; hash?: string; from?: ListPage };

export function detailUrl(hash: string, from?: ListPage) {
  return `${pageUrls.hash}/${hash}${from ? `?from=${from}` : ""}`;
}

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function usePortalRoute(): PortalRoute {
  const location = useSyncExternalStore(subscribe, () => window.location.hash);
  if (location === pageUrls.review) return { page: "review" };
  if (location === pageUrls.hash) return { page: "hash" };
  const detail = location.match(
    /^#\/(?:hash|torrents)\/([0-9a-f]{40})(?:\?from=(imdb|review))?$/i,
  );
  if (!detail) return { page: "imdb" };
  const from = detail[2]?.toLowerCase();
  return {
    page: "hash",
    hash: detail[1].toLowerCase(),
    from: from === "imdb" || from === "review" ? from : undefined,
  };
}
