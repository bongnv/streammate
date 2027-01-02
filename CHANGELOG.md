# Changelog

## 4.1.0

### Added

- Remove a torrent from your TorBox account from its detail page. Streammate keeps the saved torrent, file assignments and cooldown. Removing the torrent does not clear TorBox’s shared cache.

### Changed

- Move **Cache** out of the IMDb and Review row menus. The detail page shows **Cache** or **Remove from TorBox** based on account status. Opening details refreshes the TorBox account list only when needed. If status is unknown, neither action appears.

## 4.0.0

### Added

- Filter torrent files by **All files** or **Needs review**. Torrents opened from the Review queue show only flagged files by default. The count updates as you fix assignments.

### Removed

- Remove bulk file assignment from the portal and the admin API. Requests using `applyParent` now return `400`. Use **Edit file** in the portal or send one file ID with `imdbCode` to assign or clear a file through the API. Retry TMDB matching and Reprocess files are unchanged.

## 3.7.2

### Fixed

- Ignore dates such as `01-02-27` when assigning episodes from torrent filenames. Explicit episode tags still work, and eligible series files without an episode go to Needs review.

## 3.7.1

### Changed

- Rank TorBox cache checks by resolution, then the most recent cache hit, before quality and seeder count. After the 30 day cooldown, previously missed torrents can be checked in the same order as new torrents. Playback ranking is unchanged.

## 3.7.0

### Added

- Show newly discovered series videos in Needs review when Streammate cannot determine their episode. Conflicting season hints are not assigned automatically, and manually cleared files stay cleared when more files are discovered.

### Fixed

- Recognize paths such as `Series 2/Episode 01.avi`. A one time startup migration assigns matching files already in the database when the parent series is known and the numbering is unambiguous. Existing assignments are preserved.
- Save a higher seeder count during indexing without waiting for the torrent record to age. Zero seeders still disqualify a torrent from stream results.
- Display zero seeders in the portal. Saving an edit from torrent results now opens the edited torrent’s details.

## 3.6.9

### Fixed

- When an episode needs its first index, queue that work ahead of background refreshes from the same request. Check series, season, and episode freshness together in one database query.

## 3.6.8

### Fixed

- Use saved torrent data to build streams even on the first request for a title, so provider results cannot override stored details. If the first index write fails, the request reports an error and can be retried.

## 3.6.7

### Added

- Reprocess a torrent’s unassigned files in Review using the same rules as first indexing. Existing assignments, cleared files, and pending lookups are not changed.

### Changed

- Selecting a torrent’s IMDb ID opens the portal’s IMDb results for that code instead of going to IMDb.com.

## 3.6.6

### Fixed

- On startup, assign unassigned files in Review when the torrent’s parent IMDb code matches a cached TMDB series record and the filename identifies exactly one season and episode. The repair runs once per database and skips missing or conflicting cache records, existing assignments, and manually cleared files.

## 3.6.5

### Added

- Recognize known release groups and encoders such as `AnimeRG`, `pseudo`, and `WeSLeY` in square brackets or parentheses when no explicit group suffix is present.

### Fixed

- Preserve movie titles between bracketed release tags so files such as The Wind Rises can be matched.
- On startup, retry eligible unassigned movie files still in Review once with the updated parser. Confirmed and manually cleared files stay unchanged.

## 3.6.4

### Fixed

- Leave numbered filename prefixes such as `9. ` out of movie pack title searches. The file number remains available for episode matching. Opening brackets from quality tags no longer appear at the end of parsed titles.
- On startup, retry eligible unassigned movie files still in Review once with the updated parser. Confirmed and manually cleared files stay unchanged.

## 3.6.3

### Fixed

- Recognize release years in parentheses or brackets anywhere in a torrent name or video filename, so movie pack files like `(1986) Laputa - Castello Nel Cielo.mkv` can be matched without losing the title.
- On startup, retry unassigned movie files still flagged for review if their names can be searched. This happens once per database and leaves cleared and assigned files alone.

## 3.6.2

### Changed

- Streams are grouped by resolution: above 1440p first, then above 1080p through 1440p, then above 720p through 1080p, then 720p and below or unknown. Within each tier, streams already in your TorBox library appear first, followed by HDR, codec, and the remaining tie breakers. Exact resolution is not a tie breaker.

## 3.6.1

### Fixed

- Leave unmatched movie pack files unassigned and flag them for review instead of offering them as the torrent’s movie. A one-time startup migration removes inherited IMDb IDs from existing files still flagged for review without changing confirmed assignments.

## 3.6.0

### Added

- Look up an IMDb code in the portal to see the saved title, year, runtime, and last index time above matching torrents. The lookup reads SQLite without calling TMDB.

### Changed

- The portal has separate **IMDb**, **Hash**, and **Review** pages. Existing torrent detail links still work.

## 3.5.1

### Fixed

- A filename like `Movie.S01E02.mkv` or `Movie.2024.01.mkv` no longer blocks matching other movies in a pack. Streammate assigns the marked file to the parent movie without a TMDB search and flags it for review.
- On startup, Streammate rechecks affected movie packs once. It preserves existing assignments and pending lookups and skips archived torrents and known series.

## 3.5.0

### Added

- Choose **Needs review** in the portal to find movie packs with parent fallback assignments. Confirm or correct individual files on the torrent details page.

### Changed

- Movie packs no longer stop matching after 20 distinct movies. Streammate uses the release year from the filename, then the parent folder, or searches by title alone. Files without a useful title use the parent movie and appear for review.
- On startup, Streammate retries eligible unassigned movie pack files once, including files cleared in the portal. Existing assignments are preserved. Previous fallbacks cannot be distinguished from confirmed assignments and will not be flagged.

## 3.4.0

### Added

- Streammate now recognizes numbered series files such as `1. Pilot.mkv` and `Show - 02 - The Return.mkv`. On startup, it checks unassigned files in known, active series once using saved data. It keeps existing assignments and defaults to season 1 when there is no season hint. This can assign files previously cleared in the portal.

### Changed

- Movie pack files stay hidden while TMDB matching is pending. If a lookup finishes without a usable match, Streammate assigns the file to the torrent’s parent movie. You can correct the assignment in the portal.

## 3.3.0

### Added

- Choose **Reset cooldown** from a torrent’s row menu or detail page to let Streammate check it again on a future stream request. This does not request a download or contact TorBox.

### Changed

- **Cache** also clears the cooldown when TorBox accepts the request, even if the download is still in progress.
- Streammate waits 30 days before checking an uncached torrent again. These retries share the same priority as checks for missing files and run after normal checks.

## 3.2.0

### Added

- Hover over or tap the info icon next to Streammate to see the portal build version and open its changelog.

### Changed

- **Retry TMDB matching** now appears beside **Refresh files** when a pack has eligible unassigned movies. It retries all of them without requiring a selection.
- Streammate now discovers new videos in partially cached TorBox torrents without losing saved assignments. New videos trigger another lookup for eligible unassigned movies.
- If no saved file matches, stream requests for the original title can recheck the torrent after 30 days. Normal cache checks take priority.

## 3.1.0

### Added

- Select unassigned movie pack files in the portal and choose **Retry TMDB matching**. Use **Refresh files** to see the results.

### Changed

- Movie packs now use the first TMDB result when its release year matches and it has an IMDb ID. Numbered filenames and multiple search results no longer prevent a match. Existing assignments stay unchanged.
- On the first startup after upgrading, Stream Mate retries eligible unassigned movie pack files in active torrents. This includes eligible files previously cleared in the portal.

## 3.0.0

### Removed

- SQLite startup no longer upgrades older schemas. Use a fresh database or one with the 2.0.0 schema or later.
- The backend no longer clears archived torrents and their file assignments on startup. Databases that skip the 2.0.0 cleanup keep their archives. Restore a torrent in the portal to make it eligible for cache checks again.

## 2.0.0

### Changed

- Back up SQLite before upgrading. The backend now permanently removes all archived torrents and their file assignments from the index once per database at startup. `CLEAR_ARCHIVED_TORRENTS_ONCE` no longer controls this cleanup. Databases that completed it in 1.5.0 skip it. Later archives and TorBox downloads are unaffected.

## 1.5.0

### Added

- Server operators can set `CLEAR_ARCHIVED_TORRENTS_ONCE=true` to permanently clear all archived index entries once per database. Back up SQLite first. The default preserves archives.
- Movie packs can appear under each matched IMDb ID. Search again after background matching finishes to see newly matched movies and editions.
- View video files in the portal. Assign or clear a movie or episode, or copy the torrent’s IMDb ID to selected files.

### Changed

- Stream Mate checks torrents up to 200 GiB for movies, but still limits playback to 20 GiB per file. The portal uses the total size reported by TorBox when available.
- Playback verifies the selected file instead of guessing from size. Files containing multiple episodes and ambiguous files are not selected automatically. Refresh older stream lists if a link no longer resolves.

## 1.4.1

### Changed

- The admin portal remembers your key across tabs and browser restarts. Enter it once after upgrading. Use **Clear key** to remove it from this browser.

### Fixed

- The first search for a title now skips torrents assigned to another IMDb ID before checking the TorBox cache.

## 1.4.0

### Added

- Search the portal by IMDb code or torrent hash. Open a torrent by name, share a link to its details, or manage it from the results menu. Mobile results now use cards.
- Filter all IMDb results by name and status or sort by size, seeders and last cached without repeating the search.
- Restore archived torrents from the portal or admin API. For older archives, search for `0` and supply the missing IMDb code when restoring.

### Changed

- Archiving now keeps the IMDb code and leaves the torrent visible in the portal. The addon excludes archived hashes even when providers return them again.

### Fixed

- Editing a torrent without changing its size preserves the original byte count.

## 1.3.1

### Changed

- Streams now appear in order of highest resolution first. At the same resolution, streams already in your TorBox account (⭐) still come before other cached streams (⚡).

## 1.3.0

### Added

- Movie and series details now include an explicit IMDb ID and the original language when known. Players can use the language to select the original audio track.
- Series details now include individual season posters, including specials, when available.

## 1.2.1

### Changed

- Streammate saves new and corrected movie and series IDs in SQLite. Opening details for a known title now skips one TMDB request, even after a restart.

## 1.2.0

### Added

- Catalog and search previews now include TMDB ratings, genres, full release dates, series status and an explicit IMDb ID when available. These fields use existing TMDB requests.
- Previews also show movie or episode runtime when known. Cached titles pick it up on the next regular refresh or when Streammate fetches their details.

## 1.1.2

### Changed

- When cached streams otherwise rank equally, the release with more seeders now comes first. If seeder counts match, the larger file still comes first.

## 1.1.1

### Changed

- For shows, a cached stream with a group name now comes before a season pack without one when both have the same resolution, HDR and codec. Packs still come first when both streams have a group name or both lack one.

## 1.1.0

### Added

- Stream titles show the audio format, such as `TrueHD Atmos`, `DTS-X` or `DD+`, and the release group. Group names longer than 13 characters are cut to 10 characters and `...`.

### Changed

- Among cached streams of the same quality, releases with a group name, such as `-FLUX` or `-[YTS.MX]`, now come before larger files without one.
- YTS releases found from now on are named in scene style, such as `Title.2021.1080p.WEBRip.x264.5.1-YTS`, so YTS counts as the release group. Releases stored earlier keep their names.
- Stream titles no longer show the file size.

### Fixed

- Releases whose names start with a site prefix, such as `www.UIndex.org - Title ...`, are no longer dropped from title searches.

## 1.0.1

### Changed

- Cache checks now remember misses. Releases last seen cached and releases never checked go first, and releases that missed on their last check go last.
- Within each group, cache checks try the highest resolution first, then releases seen cached, then the best quality, so a 4K release is no longer crowded out by older 1080p hits.

## 1.0.0

### Added

- First versioned release. Stream Mate finds torrents for movies and shows from several sources and plays cached ones through TorBox.
- Install options in the install URL: `c=au` adds Australian catalogs, search and title details, and `q=fhd` caps streams at 1080p. Streams are capped at 4K by default.
