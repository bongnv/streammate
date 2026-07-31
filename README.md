# streammate

A Stremio addon that aggregates torrents from multiple sources and streams them instantly through [TorBox](https://torbox.app/). Supports movies and TV shows via IMDb and TMDB IDs.

## Features

- **Stream only** — no catalog browsing; works as a pure stream provider in Stremio
- **Multi-source torrent search** — aggregates results from EZTV, TPB, YTS, Torrentio, Zilean, Torznab, and more
- **Smart filtering** — automatic quality filtering and deduplication
- **Flexible storage** — SQLite (default) or MongoDB, selected via `DB_CONN_STRING`
- **Admin API** — JSON endpoints to inspect and manage indexed torrents
- **Docker ready** — single container image, no external services required for SQLite mode

## Tech Stack

- **Runtime**: Node.js with TypeScript
- **Framework**: Hono (lightweight web framework)
- **Storage**: SQLite (via better-sqlite3) or MongoDB
- **Structure**: npm workspaces monorepo
- **Backend build**: Webpack
- **Frontend**: React, Vite, Mantine (admin UI)
- **Testing**: Jest

## Quick Start

### From source (SQLite)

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
  -v $(pwd)/data:/data \
  ghcr.io/OWNER/streammate:main
```

Replace `OWNER` with the GitHub user or organisation that owns this repository.

### From Docker Compose

```bash
cp .env.example .env
# Edit .env: set SECRET_KEYS, TORBOX_API_TOKEN, and DB_CONN_STRING
docker compose up -d
```

For MongoDB instead of SQLite:

```bash
# Start backend + MongoDB together
DB_CONN_STRING=mongodb://mongoadmin:mongoadmin@mongo:27017/streammate?authSource=admin \
  docker compose --profile mongo up -d
```

## Configuration

### Required

| Variable | Description |
|---|---|
| `SECRET_KEYS` | Comma-separated secret keys used in addon URLs and the admin API |
| `DB_CONN_STRING` | Storage backend. Use `sqlite:<path>` or `mongodb[+srv]://...` |
| `TORBOX_API_TOKEN` | TorBox API token for streaming. Get one at [torbox.app](https://torbox.app/) |

### Optional

| Variable | Description |
|---|---|
| `PORT` | Backend port (default: `3001`) |
| `WEBSITE_HOSTNAME` | Public hostname for the addon URL (e.g. `myserver.example.com`) |
| `SCRAPINGANT_API_KEY` | ScrapingAnt key for scraping-protected sources. Startup works without it, but providers that rely on ScrapingAnt can fail or return no results until it is set |
| `TMDB_API_KEY` | TMDB key for TMDB-to-IMDb ID resolution. Required only when using `tmdb:` stream IDs |
| `ADMIN_FRONTEND_ORIGINS` | Comma-separated origins allowed to call `/api/*` |

### Storage selection

**SQLite** (recommended for most users):
```
DB_CONN_STRING=sqlite:./data/streammate.db
```
The file is created automatically. Mount the directory as a Docker volume for persistence.

**MongoDB** (for existing MongoDB users or multi-instance deployments):
```
DB_CONN_STRING=mongodb://user:pass@host:27017/streammate?authSource=admin
DB_CONN_STRING=mongodb+srv://user:pass@cluster.mongodb.net/streammate
```

The database name is parsed from the connection string path. Existing MongoDB users can point `DB_CONN_STRING` at their current database without any data migration.

## Add to Stremio

1. In Stremio, go to **Settings** → **Add-ons** → **Community**
2. Enter: `http://localhost:3001/YOUR_SECRET_KEY/manifest.json`
3. Replace `YOUR_SECRET_KEY` with a value from your `SECRET_KEYS` env variable

For a remote server, replace `localhost:3001` with your server's address.

## Test Streams

```
# Movie by IMDb
http://localhost:3001/YOUR_SECRET_KEY/stream/movie/tt0133093.json

# Movie by TMDB
http://localhost:3001/YOUR_SECRET_KEY/stream/movie/tmdb:603.json

# TV by IMDb
http://localhost:3001/YOUR_SECRET_KEY/stream/series/tt0959621:1:1.json

# TV by TMDB
http://localhost:3001/YOUR_SECRET_KEY/stream/series/tmdb:1399:1:1.json
```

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
| `GET` | `/api/torrents?imdbCode=tt1234567` | List torrents for an IMDb ID |
| `GET` | `/api/torrents/:hash` | Get a single torrent by hash |
| `POST` | `/api/torrents` | Create a torrent record |
| `PUT` | `/api/torrents/:hash` | Update a torrent record |
| `POST` | `/api/torrents/:hash/archive` | Archive a torrent |
| `POST` | `/api/torrents/:hash/cache` | Request TorBox to cache a torrent |

## CI and Publishing

The GitHub Actions workflow in `.github/workflows/ci.yml`:

- **Pull requests**: runs backend tests and build, frontend lint/tests/build, and a Docker image build (not pushed)
- **Pushes to `main`**: same checks, then builds and pushes the image to GitHub Container Registry (`ghcr.io`)
- **Version tags** (`v*`): same as main, with semantic version tags applied to the image

The image is published to `ghcr.io/OWNER/streammate`. No additional secrets are required beyond the automatic `GITHUB_TOKEN`.

## Development

```bash
npm run dev:backend       # Start backend development server
npm run dev:frontend      # Start Vite frontend development server
npm run build:backend     # Build backend production bundle
npm run build:frontend    # Build frontend production assets
npm run test              # Run all tests
npm run test:backend      # Run backend lint and tests
npm run test:frontend     # Run frontend tests
npm run lint:backend      # Check backend code quality
npm run lint:frontend     # Check frontend code quality
npm run format            # Auto-format backend code
```

## Project Structure

```
apps/backend/src/
  provider/     Torrent source integrations (EZTV, TPB, YTS, etc.)
  service/      Core business logic (search, indexing, filtering, storage)
  api/          Backend JSON API routes and middleware
  model/        Data models
  client/       External API clients (TMDB, TorBox, ScrapingAnt, TPB)
  common/       Shared utilities and constants
apps/backend/test/
  ...           Test suites mirroring src/ structure
apps/frontend/src/
  ...           React + Vite admin frontend
```
