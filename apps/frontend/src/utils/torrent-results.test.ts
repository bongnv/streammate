import { expect, test } from "vitest";
import { defaults, getTorrentResults } from "./torrent-results";

const torrents = [undefined, 100, 200, 100, undefined].map((time, index) => ({
  hash: String(index).padStart(40, "0"),
  name: `Movie.${index}`,
  size: 1500,
  seeders: 100 - index,
  imdbCode: "tt1234567",
  lastCachedAt: time === undefined ? undefined : new Date(time),
}));

test("sorts cache times with missing values last and preserves the original order for ties", () => {
  const [missing, older, newer, tied, alsoMissing] = torrents;
  expect(
    getTorrentResults(torrents, { ...defaults, sort: "lastCachedAt" }),
  ).toEqual([newer, older, tied, missing, alsoMissing]);
  expect(
    getTorrentResults(torrents, {
      ...defaults,
      sort: "lastCachedAt",
      direction: "ascending",
    }),
  ).toEqual([older, tied, newer, missing, alsoMissing]);
  expect(getTorrentResults(torrents, defaults)).toEqual([
    missing,
    older,
    newer,
    tied,
    alsoMissing,
  ]);
});

test("matches trimmed text within the name, not the hash or IMDb code", () => {
  expect(
    getTorrentResults(torrents, { ...defaults, name: "  VIE.2 " }),
  ).toEqual([torrents[2]]);
  expect(getTorrentResults(torrents, { ...defaults, name: "00" })).toEqual([]);
  expect(getTorrentResults(torrents, { ...defaults, name: "tt123" })).toEqual(
    [],
  );
});

test("combines status and name before sorting numeric sizes without mutating the source", () => {
  const rows = [
    { ...torrents[0], size: 10, archived: true },
    { ...torrents[1], size: 1 },
    { ...torrents[2], size: 2, archived: true },
  ];
  expect(
    getTorrentResults(rows, {
      ...defaults,
      status: "Archived",
      sort: "size",
      direction: "ascending",
      name: "MOV",
    }),
  ).toEqual([rows[2], rows[0]]);
  expect(getTorrentResults(rows, { ...defaults, status: "Active" })).toEqual([
    rows[1],
  ]);
});
