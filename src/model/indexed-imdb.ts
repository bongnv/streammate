export type IndexedImdb = {
    _id: string; // Format: "imdbId" for movies/complete series, "imdbId:season" for season packs, "imdbId:season:episode" for episodes
    lastIndexedAt: Date;
};
