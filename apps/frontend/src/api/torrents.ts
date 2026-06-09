import { apiRequest } from "./client";

export type TorrentDto = {
  hash: string;
  name: string;
  size: number;
  seeders: number;
  imdbCode: string;
  updatedAt?: string;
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

export function getTorrentByHash(hash: string): Promise<TorrentDto> {
  return apiRequest<TorrentDto>(`/api/torrents/${encodeURIComponent(hash)}`);
}

export function listTorrentsByImdbCode(
  imdbCode: string,
): Promise<TorrentDto[]> {
  const params = new URLSearchParams({ imdbCode });
  return apiRequest<TorrentDto[]>(`/api/torrents?${params.toString()}`);
}

export function createTorrent(input: CreateTorrentInput): Promise<TorrentDto> {
  return apiRequest<TorrentDto>("/api/torrents", {
    method: "POST",
    body: input,
  });
}

export function updateTorrent(
  hash: string,
  input: UpdateTorrentInput,
): Promise<TorrentDto> {
  return apiRequest<TorrentDto>(`/api/torrents/${encodeURIComponent(hash)}`, {
    method: "PUT",
    body: input,
  });
}
