import type { TorrentDto } from "../api/torrents";

export const isHash = (value: string) => /^[a-f0-9]{40}$/i.test(value);
export const isImdb = (value: string) =>
  value === "0" || /^tt\d*[1-9]\d*$/.test(value);
export const canonicalImdb = (value: string) =>
  value === "0"
    ? value
    : `tt${value.slice(2).replace(/^0+/, "").padStart(7, "0")}`;
export const statuses = ["All", "Active", "Archived"] as const;
export const columns = [
  { key: "size", label: "Size" },
  { key: "seeders", label: "Seeders" },
  { key: "lastCachedAt", label: "Last cached" },
] as const;
export type Column = (typeof columns)[number]["key"];
export type ResultOptions = {
  name: string;
  status: (typeof statuses)[number];
  sort: Column;
  direction: "ascending" | "descending";
  page: number;
};
export const defaults: ResultOptions = {
  name: "",
  status: "All",
  sort: "seeders",
  direction: "descending",
  page: 1,
};
export function getTorrentResults(
  torrents: readonly TorrentDto[],
  { name, status, sort, direction }: ResultOptions,
) {
  const query = name.trim().toLowerCase();
  const matches = torrents.filter(
    (row) =>
      (status === "All" || Boolean(row.archived) === (status === "Archived")) &&
      row.name.toLowerCase().includes(query),
  );
  const value = (row: TorrentDto) =>
    sort === "lastCachedAt" ? row.lastCachedAt?.getTime() : row[sort];
  return matches.sort((a, b) => {
    const left = value(a),
      right = value(b);
    if (left === right) return 0;
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    return direction === "ascending" ? left - right : right - left;
  });
}
