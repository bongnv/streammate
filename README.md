# streammate

A Stremio addon that aggregates torrents from multiple sources and streams them instantly through [TorBox](https://torbox.app/). Supports movies and TV shows via IMDb and TMDB IDs.

## Features

- **Stream only** — no catalog browsing; works as a pure stream provider in Stremio
- **Multi-source torrent search** — aggregates results from EZTV, TPB, YTS, Torrentio, Zilean, Torznab, and more
- **Smart filtering** — automatic quality filtering and deduplication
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

## Configuration

### Required

| Variable | Description |
|---|---|
| `SECRET_KEYS` | Comma-separated secret keys used in addon URLs and the admin API |
| `DB_CONN_STRING` | SQLite database path in `sqlite:<path>` form |
| `TORBOX_API_TOKEN` | TorBox API token for streaming. Get one at [torbox.app](https://torbox.app/) |

### Optional

| Variable | Description |
|---|---|
| `PORT` | Backend port. The sample dotenv file and Docker use `3001`. A standalone binary defaults to `3000`. |
| `WEBSITE_HOSTNAME` | Public hostname for the addon URL (e.g. `myserver.example.com`) |
| `SCRAPINGANT_API_KEY` | ScrapingAnt key for scraping-protected sources. Startup works without it, but providers that rely on ScrapingAnt can fail or return no results until it is set |
| `MAGNETZ_API_KEY` | Enables Magnetz movie and TV searches by IMDb ID via Torznab. Get an `mgz_` key from [Magnetz Apps & API](https://magnetz.eu/account/apps#api-key) with an active membership. |
| `RARBG_API_KEY` | Optional key for higher limits on The RarBg Torznab searches. [The RarBg API guide](https://therarbg.to/developers/#keys) |
| `TMDB_API_KEY` | TMDB key for TMDB-to-IMDb ID resolution. Required only when using `tmdb:` stream IDs |
| `ADMIN_FRONTEND_ORIGINS` | Comma-separated origins allowed to call `/api/*`. Must include the full scheme, e.g. `https://streammate-portal.bongnv.com`. Supports multiple values: `https://app.example.com,http://localhost:5173` |

### Storage

```
DB_CONN_STRING=sqlite:./data/streammate.db
```

The SQLite file is created automatically. The Go backend can open a database from an earlier Streammate release using the same path. Mount the parent directory as a Docker volume for persistence.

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

## Project Structure

```
apps/backend/
  main.go       Server startup and configuration
  server.go     Stremio and admin HTTP routes
  storage.go    SQLite schema and queries
  index.go      Search coordination and index refreshes
  provider_catalog.go  Provider endpoints, transports, and search registration
  providers.go  Torrent provider request and response adapters
  meta_search.go  Metadata-based keyword search and account cache lookup
  torznab.go    Torznab queries and RSS parsing
  torbox.go     TorBox cache checks, file selection, and downloads
  media.go      Media IDs, release metadata, and filtering
  upstream.go   HTTP requests and ScrapingAnt throttling
apps/frontend/src/
  ...           React + Vite admin frontend
```
