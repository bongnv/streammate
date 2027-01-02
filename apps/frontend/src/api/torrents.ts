import { apiRequest } from "./client";
import { ApiError } from "./errors";
import { parseFileSize } from "../utils/file-size";

export type TorrentDto = {
  hash: string;
  name: string;
  size: number;
  seeders: number;
  imdbCode: string;
  archived?: boolean;
  fallbackCount?: number;
  relatedImdbCodes?: string[];
  updatedAt?: Date;
  lastCachedAt?: Date;
};

export type CreateTorrentInput = {
  hash: string;
  name: string;
  size: number;
  seeders: number;
  imdbCode: string;
};

export type UpdateTorrentInput = {
  hash?: string;
  name: string;
  size: number;
  seeders: number;
  imdbCode: string;
};

export type CacheTorrentResult = {
  hash: string;
  torrentId: number;
  name: string;
  size: number;
  downloadState: string;
  downloadFinished: boolean;
  downloadPresent: boolean;
  alreadyAdded: boolean;
};

export type TorrentDetail = TorrentDto & { inTorBox?: boolean };

export async function getTorrentByHash(hash: string): Promise<TorrentDetail> {
  const response = await apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}`,
  );
  const torrent = normalizeTorrent(response);
  const inTorBox = isRecord(response)
    ? getBooleanProperty(response, "inTorBox")
    : undefined;
  return inTorBox === undefined ? torrent : { ...torrent, inTorBox };
}

export function listTorrentsForReview(): Promise<TorrentDto[]> {
  return apiRequest<unknown>("/api/torrents?needsReview=true").then(
    normalizeTorrentList,
  );
}

export type ImdbDetails = {
  kind: "movie" | "series";
  title?: string;
  year?: number;
  runtimeMinutes?: number;
};

export type ImdbLookup = {
  imdbCode: string;
  details?: ImdbDetails;
  lastIndexedAt?: Date;
  torrents: TorrentDto[];
};

export function lookupImdb(imdbCode: string): Promise<ImdbLookup> {
  return apiRequest<unknown>(`/api/imdb/${encodeURIComponent(imdbCode)}`).then(
    normalizeImdbLookup,
  );
}

function normalizeImdbLookup(raw: unknown): ImdbLookup {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.torrents) ||
    typeof raw.imdbCode !== "string" ||
    !/^(?:0|tt\d*[1-9]\d*)$/.test(raw.imdbCode)
  ) {
    throw new ApiError(500, "Invalid IMDb lookup response", raw);
  }
  const details = raw.details;
  return {
    imdbCode: raw.imdbCode,
    torrents: raw.torrents.map(normalizeTorrent),
    lastIndexedAt: getDateProperty(raw, "lastIndexedAt"),
    details:
      isRecord(details) &&
      (details.kind === "movie" || details.kind === "series")
        ? {
            kind: details.kind,
            title: getStringProperty(details, "title"),
            year: positiveInt(details.year),
            runtimeMinutes: positiveInt(details.runtimeMinutes),
          }
        : undefined,
  };
}

function positiveInt(value: unknown): number | undefined {
  return nonnegative(value) && value > 0 ? value : undefined;
}

export function createTorrent(input: CreateTorrentInput): Promise<TorrentDto> {
  return apiRequest<unknown>("/api/torrents", {
    method: "POST",
    body: input,
  }).then(normalizeTorrent);
}

export function updateTorrent(
  hash: string,
  input: UpdateTorrentInput,
): Promise<TorrentDto> {
  return apiRequest<unknown>(`/api/torrents/${encodeURIComponent(hash)}`, {
    method: "PUT",
    body: input,
  }).then(normalizeTorrent);
}

export function archiveTorrent(hash: string): Promise<TorrentDto> {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/archive`,
    {
      method: "POST",
    },
  ).then(normalizeTorrent);
}

export function restoreTorrent(
  hash: string,
  imdbCode?: string,
): Promise<TorrentDto> {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/restore`,
    {
      method: "POST",
      body: imdbCode ? { imdbCode } : undefined,
    },
  ).then(normalizeTorrent);
}

export function resetCooldown(hash: string): Promise<TorrentDto> {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/reset-cooldown`,
    { method: "POST" },
  ).then(normalizeTorrent);
}

export function cacheTorrent(hash: string): Promise<CacheTorrentResult> {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/cache`,
    {
      method: "POST",
    },
  ).then(normalizeCacheTorrentResult);
}

export async function removeTorrentFromTorBox(hash: string): Promise<void> {
  const response = await apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/cache`,
    { method: "DELETE" },
  );
  if (
    !isRecord(response) ||
    getBooleanProperty(response, "inTorBox") !== false
  ) {
    throw new ApiError(500, "TorBox removal could not be verified", response);
  }
}

function normalizeTorrentList(response: unknown): TorrentDto[] {
  const torrents = Array.isArray(response)
    ? response
    : getArrayProperty(response, "torrents");

  if (!torrents) {
    throw new ApiError(500, "Torrent list response was not an array", response);
  }

  return torrents.map(normalizeTorrent);
}

function normalizeTorrent(response: unknown): TorrentDto {
  if (!isRecord(response)) {
    throw new ApiError(500, "Torrent response was not an object", response);
  }

  const hash = getStringProperty(response, "hash", "_id");
  const name = getStringProperty(response, "name");
  const size = getSizeProperty(response, "size");
  const seeders = getNumberProperty(response, "seeders", "seeds");
  const imdbCode = getImdbCode(response);
  const archived = getBooleanProperty(response, "archived") ?? imdbCode === "0";
  const updatedAt = getDateProperty(response, "updatedAt");
  const lastCachedAt = getDateProperty(response, "lastCachedAt");

  if (
    !hash ||
    !name ||
    size === null ||
    !Number.isFinite(size) ||
    size < 0 ||
    seeders === null ||
    !imdbCode
  ) {
    throw new ApiError(500, "Torrent response was missing fields", response);
  }

  return {
    hash,
    name,
    size,
    seeders,
    imdbCode,
    ...(Array.isArray(response.relatedImdbCodes)
      ? {
          relatedImdbCodes: response.relatedImdbCodes.filter(
            (code): code is string =>
              typeof code === "string" && /^tt[0-9]+$/.test(code),
          ),
        }
      : {}),
    ...(nonnegative(response.fallbackCount)
      ? { fallbackCount: response.fallbackCount }
      : {}),
    ...(archived ? { archived } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(lastCachedAt ? { lastCachedAt } : {}),
  };
}

function normalizeCacheTorrentResult(response: unknown): CacheTorrentResult {
  if (!isRecord(response)) {
    throw new ApiError(500, "Cache response was not an object", response);
  }

  const hash = getStringProperty(response, "hash");
  const torrentId = getNumberProperty(response, "torrentId");
  const name = getStringProperty(response, "name");
  const size = getSizeProperty(response, "size");
  const downloadState = getStringProperty(response, "downloadState") || "";
  const downloadFinished = getBooleanProperty(response, "downloadFinished");
  const downloadPresent = getBooleanProperty(response, "downloadPresent");
  const alreadyAdded = getBooleanProperty(response, "alreadyAdded");

  if (
    !hash ||
    torrentId === null ||
    !name ||
    size === null ||
    downloadFinished === undefined ||
    downloadPresent === undefined ||
    alreadyAdded === undefined
  ) {
    throw new ApiError(500, "Cache response was missing fields", response);
  }

  return {
    hash,
    torrentId,
    name,
    size,
    downloadState,
    downloadFinished,
    downloadPresent,
    alreadyAdded,
  };
}

function getArrayProperty(value: unknown, key: string): unknown[] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const property = value[key];
  return Array.isArray(property) ? property : undefined;
}

function getStringProperty(
  value: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const property = value[key];
    if (typeof property === "string" && property.trim()) {
      return property.trim();
    }
  }

  return undefined;
}

function getDateProperty(
  value: Record<string, unknown>,
  key: string,
): Date | undefined {
  const text = getStringProperty(value, key);
  if (!text) return undefined;

  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function getNumberProperty(
  value: Record<string, unknown>,
  ...keys: string[]
): number | null {
  for (const key of keys) {
    const property = value[key];
    if (typeof property === "number" && Number.isFinite(property)) {
      return property;
    }

    if (typeof property === "string") {
      const parsed = Number(property.trim());
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }

  return null;
}

function getBooleanProperty(
  value: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const property = value[key];
  return typeof property === "boolean" ? property : undefined;
}

function getSizeProperty(
  value: Record<string, unknown>,
  key: string,
): number | null {
  const property = value[key];
  if (typeof property === "string") {
    try {
      return parseFileSize(property);
    } catch {
      return getNumberProperty(value, key);
    }
  }

  return getNumberProperty(value, key);
}

function getImdbCode(value: Record<string, unknown>): string | undefined {
  const imdbCode = getStringProperty(value, "imdbCode");
  if (imdbCode) {
    return imdbCode;
  }

  const imdbId = getNumberProperty(value, "imdbId");
  if (imdbId === null) {
    return undefined;
  }

  return imdbId === 0 ? "0" : `tt${`${imdbId}`.padStart(7, "0")}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type TorrentFile = {
  id: number;
  path: string;
  size: number;
  imdbCode: string | null;
  season: number | null;
  episode: number | null;
  lookupPending: boolean;
  fallback?: boolean;
  unsupported: boolean;
  canRetry?: boolean;
};
export type FileEdit =
  | { ids: number[]; retryMatching: true }
  | {
      ids: [number];
      imdbCode: string | null;
      season: number | null;
      episode: number | null;
    };

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function normalizeFile(raw: unknown): TorrentFile {
  if (isRecord(raw)) {
    const {
      id,
      path,
      size,
      imdbCode,
      season,
      episode,
      lookupPending,
      unsupported,
    } = raw;
    if (
      nonnegative(id) &&
      id > 0 &&
      typeof path === "string" &&
      path.trim() &&
      nonnegative(size) &&
      size > 0 &&
      typeof lookupPending === "boolean" &&
      typeof unsupported === "boolean" &&
      (imdbCode === null ||
        (typeof imdbCode === "string" &&
          /^tt\d*[1-9]\d*$/.test(imdbCode) &&
          !lookupPending &&
          !unsupported)) &&
      ((season === null && episode === null) ||
        (imdbCode && nonnegative(season) && nonnegative(episode)))
    ) {
      return {
        id,
        path,
        size,
        imdbCode,
        season,
        episode,
        lookupPending,
        fallback: raw.fallback === true && !lookupPending && season === null,
        unsupported,
        canRetry:
          raw.canRetry === true &&
          !lookupPending &&
          !unsupported &&
          imdbCode === null,
      };
    }
  }
  throw new ApiError(500, "Invalid torrent file", raw);
}
function normalizeFiles(raw: unknown) {
  if (!isRecord(raw) || !Array.isArray(raw.files))
    throw new ApiError(500, "Invalid torrent files", raw);
  return {
    torrent: normalizeTorrent(raw.torrent),
    files: raw.files.map(normalizeFile),
  };
}
export function getFiles(hash: string) {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/files`,
  ).then(normalizeFiles);
}
export function updateFiles(hash: string, body: FileEdit) {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/files`,
    { method: "PUT", body },
  ).then(normalizeFiles);
}

export function reprocessFiles(hash: string) {
  return apiRequest<unknown>(
    `/api/torrents/${encodeURIComponent(hash)}/files/reprocess`,
    { method: "POST" },
  ).then((raw) => {
    const result = normalizeFiles(raw);
    const report = isRecord(raw) ? raw.report : undefined;
    if (
      !isRecord(report) ||
      !nonnegative(report.assigned) ||
      !nonnegative(report.queued) ||
      !nonnegative(report.needsReview)
    ) {
      throw new ApiError(500, "Invalid file reprocessing report", raw);
    }
    return {
      ...result,
      report: {
        assigned: report.assigned,
        queued: report.queued,
        needsReview: report.needsReview,
      },
    };
  });
}
