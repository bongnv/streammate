# Changelog

## 1.0.1

### Changed

- Cache checks now remember misses. Releases last seen cached and releases never checked go first, and releases that missed on their last check go last.
- Within each group, cache checks try the highest resolution first, then releases seen cached, then the best quality, so a 4K release is no longer crowded out by older 1080p hits.

## 1.0.0

### Added

- First versioned release. Stream Mate finds torrents for movies and shows from several sources and plays cached ones through TorBox.
- Install options in the install URL: `c=au` adds Australian catalogs, search and title details, and `q=fhd` caps streams at 1080p. Streams are capped at 4K by default.
