export type IndexedTorrent = {
    _id: string;
    imdbId: number;
    name: string;
    size: number;
    seeders: number;
    updatedAt: Date;
    lastCachedAt?: Date;
};
