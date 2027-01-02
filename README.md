# streammate

A Stremio addon that aggregates torrents from multiple sources and streams them instantly through [TorBox](https://torbox.app/). Supports movies and TV shows via IMDb IDs.

## Features

- **Streams** — works as a stream provider for any title with an IMDb ID
- **Optional catalogs** — the `c=au` install option adds Australian home rows, search and title details from TMDB
- **Multi-source torrent search** — aggregates results from EZTV, TPB, YTS, Torrentio, Zilean, Torznab, and more
- **Smart filtering** — automatic quality filtering and deduplication, with an optional Full HD cap
- **SQLite storage** — simple local storage via `DB_CONN_STRING`
- **Admin API** — JSON endpoints to inspect and manage indexed torrents
- **Docker ready** — single container image, no external services required

## Tech Stack

- **Backend**: Go 1.26+ with go-chi for HTTP routing
- **Storage**: SQLite with the `modernc.org/sqlite` driver
- **Frontend**: React, Vite, Mantine and Vitest in an npm workspace

## Quick Start

### From source (SQLite)

Install Go 1.26+ and Node.js 24.

```bash
npm install
cp .env.example .env
# Edit .env: set SECRET_KEYS and TORBOX_API_TOKEN at minimum
npm run dev:backend
```

The backend starts on `http://localhost:3001`. To run the admin frontend:

```bash
npm run dev:frontend
```

The frontend starts on `http://localhost:5173` and proxies `/api` to the backend.

### From Docker

```bash
# Pull the latest image from GitHub Container Registry
docker pull ghcr.io/OWNER/streammate:main

# Run with SQLite (data persisted to ./data/)
docker run -d \
  -p 3001:3001 \
  -e DB_CONN_STRING=sqlite:/data/streammate.db \
  -e SECRET_KEYS=your-secret-key \
  -e TORBOX_API_TOKEN=your-torbox-token \
  -e TMDB_API_KEY=your-tmdb-key \
  -v $(pwd)/data:/data \
  ghcr.io/OWNER/streammate:main
```

Replace `OWNER` with the GitHub user or organisation that owns this repository.

### From Docker Compose

```bash
cp .env.example .env
# Edit .env: set SECRET_KEYS, TORBOX_API_TOKEN, TMDB_API_KEY, and DB_CONN_STRING
docker compose up -d
```

## Configuration

### Required

| Variable | Description |
|---|---|
| `SECRET_KEYS` | Comma-separated secret keys used in addon URLs and the admin API |
| `DB_CONN_STRING` | SQLite database path in `sqlite:<path>` form |
| `TORBOX_API_TOKEN` | TorBox API token for streaming. Get one at [torbox.app](https://torbox.app/) |
| `TMDB_API_KEY` | TMDB v3 key or v4 token. Supplies the titles and years used for keyword torrent searches, and the catalogs, search and title details of the `c=au` install option. Get one at [themoviedb.org](https://www.themoviedb.org/settings/api) |

### Optional

| Variable | Description |
|---|---|
| `PORT` | Backend port. The sample dotenv file and Docker use `3001`. A standalone binary defaults to `3000`. |
| `WEBSITE_HOSTNAME` | Public hostname for the addon URL (e.g. `myserver.example.com`) |
| `SCRAPINGANT_API_KEY` | ScrapingAnt key for scraping-protected sources. Startup works without it, but providers that rely on ScrapingAnt can fail or return no results until it is set |
| `MAGNETZ_API_KEY` | Enables Magnetz movie and TV searches by IMDb ID via Torznab. Get an `mgz_` key from [Magnetz Apps & API](https://magnetz.eu/account/apps#api-key) with an active membership. |
| `RARBG_API_KEY` | Optional key for higher limits on The RarBg Torznab searches. [The RarBg API guide](https://therarbg.to/developers/#keys) |
| `ADMIN_FRONTEND_ORIGINS` | Comma-separated origins allowed to call `/api/*`. Must include the full scheme, e.g. `https://streammate-portal.bongnv.com`. Supports multiple values: `https://app.example.com,http://localhost:5173` |

### Storage

```
DB_CONN_STRING=sqlite:./data/streammate.db
```

Streammate creates the SQLite file automatically. Mount the parent directory as a Docker volume for persistence.

For existing databases, Streammate requires the 2.0.0 schema or later. Startup no longer adds missing columns or converts old archive records. Back up older databases before upgrading. Version 2.0.0 automatically deletes archived torrents and their file assignments the first time it runs the archive cleanup.

## Add to Stremio

1. In Stremio, go to **Settings** → **Add-ons** → **Community**
2. Enter: `http://localhost:3001/YOUR_SECRET_KEY/manifest.json`
3. Replace `YOUR_SECRET_KEY` with a value from your `SECRET_KEYS` env variable

For a remote server, replace `localhost:3001` with your server's address.

Add install options as one path segment before `manifest.json`, joined with `&`:

| Option | Effect |
|---|---|
| `c=au` | Adds catalogs, search and title details. Place the addon above Cinemeta so its title details are used. Titles TMDB does not know fall back to the next addon. |
| `q=fhd` | Caps streams at 1080p. The default is `q=4k`, which caps streams at 2160p. |

Catalog previews and title details use TMDB scores for `imdbRating`. Some clients, including Nuvio TV, display these scores with an IMDb label.

For example, `http://localhost:3001/YOUR_SECRET_KEY/c=au&q=fhd/manifest.json` adds catalogs and caps streams at 1080p. The older `catalog=au` segment is no longer accepted, so reinstall those addons with `c=au`.

## Test Streams

Streams are grouped by resolution: above 1440p first, then above 1080p through 1440p, then above 720p through 1080p, then 720p and below or unknown. Within each tier, streams already in your TorBox library appear first, followed by HDR, codec, and the remaining tie breakers. Exact resolution is not a tie breaker.

```
# Movie by IMDb
http://localhost:3001/YOUR_SECRET_KEY/stream/movie/tt0133093.json

# TV by IMDb
http://localhost:3001/YOUR_SECRET_KEY/stream/series/tt0959621:1:1.json
```

## Admin portal

The portal stores your admin key in `localStorage` on this browser. Tabs on the same origin share the key, and it persists after the browser closes. Use a trusted browser profile. Select **Clear key** to remove it. The portal also removes the key if the API rejects it with a 401 or 403.

On **IMDb**, enter a code to see saved title details, the last index time, and all matching torrents, including matches on individual files. For a series, the last index time includes season and episode searches. This lookup reads SQLite only and skips details that are not stored. Filter by name or archive status and sort by size, seeders or last cached. The portal applies these controls to all results before pagination.

Select a torrent name from a list or enter its hash on **Hash** to open it. Select the torrent’s IMDb ID to look it up on the portal’s **IMDb** page. You can copy the hash, request caching, edit, archive or restore from the detail page or the row menu. If a hash is not indexed, you can still request caching or create a record.

**Review** lists torrents with file assignments that need review. Select a torrent to open its **Needs review** file list. Choose **All files** to see the rest. Torrents opened from search show **All files** first. In **Files**, select **Reprocess files** to run the initial classification rules on the saved list. Only unassigned files in Review can change. Matching movies are queued for the usual TMDB lookup, and series episodes can be assigned from the available season and episode clues. The parent IMDb ID must match an unambiguous cached movie or series record. This action does not check TorBox or request a download.

**Files** shows all videos Streammate has seen for the torrent across TorBox cache checks. Only files present in the current TorBox response can be offered for playback. When a check reveals a new video, Streammate keeps saved assignments and retries matching eligible unassigned movies, including files cleared in the portal.

If TorBox reports a torrent is not cached, Streammate waits 30 days before checking it again. Another miss restarts the wait. The same interval applies when the torrent has saved files but none matches the requested movie or episode under its original IMDb ID. Both retries run on demand after normal checks, within the same request limit. There is no scheduled scan.

Choose **Reset cooldown** from the row menu or detail page to allow another check on the next eligible stream request. It does not contact TorBox or change the last cached date, saved files or assignments. **Cache** requests a download and also resets the cooldown on success, even if TorBox is still downloading. If a stream request sees a miss before the download finishes, the 30 day wait starts again.

**Cache** and **Remove from TorBox** are not in the row menu. On an indexed torrent’s detail page, they share one spot. Streammate uses its TorBox account list and refreshes it when needed. If the account status is unknown, neither action appears. Removing a torrent stops an active download and removes it from your TorBox account, but keeps the Streammate record, file assignments and cooldown. If the shared TorBox cache still has it, playing it may add it back to your account.

**File assignments.** Each playable file has its own IMDb ID. For series, Streammate assigns the torrent’s IMDb ID to each detected episode without comparing titles. Editing the torrent does not change those IDs. Use **Edit file** to assign a movie, set one season and episode, or clear the assignment. A manual change cancels pending matching for that file. Files containing multiple episodes are read only. Choose **Retry TMDB matching** to retry all eligible unassigned movies in the active pack. **Refresh files** reloads the saved assignments without contacting TMDB or TorBox.

Stream Mate checks torrents up to 200 GiB and plays individual files from 100 MiB to 20 GiB. It uses the TorBox total for the torrent and the selected file size for the stream.

**Movie packs.** Streammate checks each distinct movie in a pack. It uses the release year in the filename first, then a single year from the immediate parent folder. Without a clear year it searches by title alone. Streammate takes the first TMDB result if it has an IMDb ID and matches any supplied year. Pending files stay hidden from addon streams. Temporary errors leave them pending for retry. Single movies and series do not trigger pack lookups.

Movie pack filenames can place a release year in parentheses or brackets before, after, or in the middle of the title. For example, `(1986) Laputa - Castello Nel Cielo.mkv` keeps the full title for matching.

**Needs review** lists torrents with unassigned files because TMDB found no usable match, the filename had no useful title, or a movie pack filename looked like an episode. Files such as `Movie.S01E02.mkv` and `Movie.2024.01.mkv` skip TMDB lookup in a movie pack. These files are not offered for playback until assigned. Verify the match, then select the file to apply the torrent’s IMDb ID or choose **Edit file** to enter a different assignment. Successful title only matches are not flagged.

**Series review repair in 3.6.6:** On startup, Streammate assigns unassigned files still flagged for review if the torrent’s saved parent IMDb code matches a cached TMDB series record and the filename has an explicit season and single episode, such as `S01E01`. Missing or conflicting cache records leave the file in Review. This runs once per database without contacting TMDB and skips archived torrents, existing assignments, and unflagged files that may have been manually cleared.

**Review retry in 3.6.3, 3.6.4, and 3.6.5:** On startup, Streammate queues unassigned movie files still flagged for review if the parser finds a usable title. Each of these releases adds a retry that runs once per database, even if the earlier retry already ran. The usual background matcher searches TMDB, and files without a match return to Review. Assigned files, manually cleared files, and archived torrents are left alone.

**Review cleanup in 3.6.1:** On startup, Streammate removes the inherited IMDb ID from files still flagged for review, leaving them in the queue. This runs once per database, preserves confirmed assignments and file IDs, and does not contact TMDB or TorBox. Older fallbacks without a review flag cannot be distinguished from confirmed assignments and are left unchanged.

**Numbered episodes.** Explicit episode tags take priority. Streammate also recognizes `1. Pilot.mkv`, `01 - Pilot.mkv` and `Show - 01 - Pilot.mkv`. It looks for the season in the filename, then the nearest folder, then the torrent name. Without a season hint it uses the requested season, or season 1 when there is no request. A season range alone is not enough to assign a file.

On the first startup with 3.4.0, Streammate checks unassigned files in active series identified by a saved episode for the parent IMDb ID or the local TMDB title cache. It skips pending movie lookups and keeps existing assignments and cache times. A file cleared in the portal looks like any other unassigned file and may be assigned again. This runs once per database and does not contact TMDB or TorBox.

**Movie pack retry in 3.5.0:** On startup, Stream Mate queues eligible unassigned files in active movie packs for another TMDB lookup once per database. This includes files cleared in the portal because they look the same as failed matches. Existing assignments are preserved. Fallbacks saved before this upgrade are indistinguishable from confirmed assignments and are not flagged. The retry uses stored filenames and sizes, so it does not need another TorBox cache check.

**Movie pack retry in 3.5.1:** On startup, Streammate rechecks active movie packs with episode markers or a track number after the year once per database. This can reassign files cleared in the portal. It preserves existing assignments, pending lookups and cache times. It skips torrents with saved episodes or a series entry for the parent IMDb ID in the local TMDB cache.

Each server paces TMDB traffic at 20 requests per second, including up to two per second for matching. A TMDB 429 pauses both until `Retry-After` or for 60 seconds if the value is missing or invalid. Servers sharing a token also share its quota.

Archived torrents stay in the portal but are excluded from new addon stream results. Archiving blocks new playback requests but cannot revoke external download links already issued to clients. Earlier releases discarded the IMDb code when archiving. To find those records, search for `0` or the hash. Restore prompts for the missing IMDb code.

## Admin API

Manage indexed torrents via the JSON admin API. Requests require a `SECRET_KEYS` value as a bearer token:

```bash
curl \
  -H "Authorization: Bearer YOUR_SECRET_KEY" \
  "http://localhost:3001/api/torrents?imdbCode=tt0133093"
```

Available endpoints:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/imdb/:code` | Read saved title details, last index time, and matching torrents without contacting TMDB |
| `GET` | `/api/torrents?imdbCode=tt1234567` | List active and archived torrents for an IMDb ID |
| `GET` | `/api/torrents/:hash` | Get a single torrent by hash, with `inTorBox` when account status is known |
| `GET` | `/api/torrents/:hash/files` | Read the torrent and its stored video files |
| `PUT` | `/api/torrents/:hash/files` | Assign `{"ids":[7],"imdbCode":"tt0133093"}`, add both `season` and `episode` for a series, clear with `{"ids":[7],"imdbCode":null}`, or queue eligible files (`canRetry`) with `{"ids":[7,8],"retryMatching":true}` |
| `POST` | `/api/torrents` | Create a torrent record |
| `PUT` | `/api/torrents/:hash` | Update a torrent record |
| `POST` | `/api/torrents/:hash/archive` | Archive a torrent without removing its IMDb code |
| `POST` | `/api/torrents/:hash/restore` | Restore without a request body. Only for records missing an IMDb code, send `{"imdbCode":"tt1234567"}`. |
| `POST` | `/api/torrents/:hash/reset-cooldown` | Clear the wait for an indexed torrent without contacting TorBox |
| `POST` | `/api/torrents/:hash/cache` | Request TorBox to cache a torrent and clear its cooldown on success |
| `DELETE` | `/api/torrents/:hash/cache` | Remove the torrent from your TorBox account, leaving Streammate data unchanged |

## CI and Publishing

The GitHub Actions workflow in `.github/workflows/ci.yml`:

- **Pull requests**: runs backend tests and build, frontend lint/tests/build, and a Docker image build (not pushed)
- **Pushes to `main`**: same checks, then builds and pushes the image to GitHub Container Registry (`ghcr.io`). Runs on `main` queue so images publish in push order. Only `main` publishes, including manual runs
- **New versions**: when a push to `main` brings a version in `apps/backend/VERSION` that has no `v*` tag yet, CI also applies the semantic version tags to the image and pushes the Git tag. See [RELEASING.md](RELEASING.md)
- Docker images are published for both `linux/amd64` and `linux/arm64` so the same tag works on x86 and ARM VPS hosts

The image is published to `ghcr.io/OWNER/streammate`. No additional secrets are required beyond the automatic `GITHUB_TOKEN`.

## Development

```bash
npm run dev:backend       # Start backend development server
npm run dev:frontend      # Start Vite frontend development server
npm run build:backend     # Build the backend binary
npm run build:frontend    # Build frontend production assets
npm start                 # Run the built binary with the current environment
npm run test              # Run all tests
npm run test:backend      # Run Go tests with the race detector
npm run test:frontend     # Run frontend tests
npm run lint:backend      # Check backend code quality
npm run lint:frontend     # Check frontend code quality
npm run format            # Format backend and frontend code
```
