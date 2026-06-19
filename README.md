# streammate

A Stremio addon that aggregates torrents from multiple sources to provide instant streaming access to movies and TV shows. Search across multiple torrent providers and stream directly through Stremio.

## Features

- **Multi-source torrent search** - Aggregates results from EZTV, TPB, YTS, Torrentio, Zilean, Torznab, and more
- **Instant streaming** - Stream torrents directly through Stremio without external clients
- **Smart filtering** - Automatic quality filtering and deduplication
- **MongoDB indexing** - Cache and index torrent metadata for faster searches
- **API integrations** - TorBox for streaming, ScrapingAnt for web scraping
- **Admin API** - JSON endpoints to manage and view indexed torrents

## Tech Stack

- **Runtime**: Node.js with TypeScript
- **Framework**: Hono (lightweight web framework)
- **Database**: MongoDB
- **Structure**: npm workspaces monorepo
- **Backend build**: Webpack
- **Frontend**: React, Vite, Mantine
- **Testing**: Jest
- **Code Quality**: ESLint & Prettier

## Quick Start

```bash
npm install
cp .env.example .env
# Edit .env and add SCRAPINGANT_API_KEY, TMDB_API_KEY, and TORBOX_API_TOKEN
docker-compose up -d
npm run dev:backend
```

The backend will start on `http://localhost:3001` by default. To run the admin frontend locally, start a second terminal:

```bash
npm run dev:frontend
```

The frontend will start on `http://localhost:5173` and proxy `/api` requests to the backend port from `.env`.

## Configuration

Required environment variables:

- `PORT` - Backend server port
- `SECRET_KEYS` - Comma-separated secret keys for authentication
- `VITE_DEV_SERVER_PORT` - Local Vite frontend port
- `ADMIN_FRONTEND_ORIGINS` - Comma-separated deployed frontend origins allowed to call `/api/*`; local Vite origins are derived from `VITE_DEV_SERVER_PORT`
- `SCRAPINGANT_API_KEY` - ScrapingAnt API key for web scraping (get from https://scrapingant.com/)
- `TMDB_API_KEY` - TMDB API key for catalogs and TMDB-to-IMDb ID resolution
- `TORBOX_API_TOKEN` - TorBox API token for streaming (get from https://torbox.app/)
- `DB_CONN_STRING` - MongoDB connection string (default: docker-compose setup)

Frontend environment variables:

- `VITE_BACKEND_URL` - Optional Vite dev proxy target override. Leave blank locally to use `http://localhost:${PORT}`.
- `VITE_API_BASE_URL` - Backend base URL for deployed frontend builds. Local development can use the Vite `/api` proxy.

## CI Deployment

The single GitHub Actions workflow in `.github/workflows/ci.yml` validates pull requests and deploys pushes to `main`.
Pull requests run backend tests/build and frontend lint/tests/build separately.
Pushes to `main` run the same checks, then deploy the backend to Azure and the frontend to Cloudflare Pages.

Required GitHub secrets:

- `AZURE_WEBAPP_PUBLISH_PROFILE`
- `CLOUDFLARE_API_TOKEN`

Required GitHub `Production` environment variables:

- `ADMIN_FRONTEND_ORIGINS`
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_PROJECT_NAME`
- `VITE_API_BASE_URL`

`ADMIN_FRONTEND_ORIGINS` is read by the `Build backend` job and inlined into the bundled backend artifact. It is not read from Azure runtime settings.

`VITE_API_BASE_URL` is read by the `Build frontend` job before the Cloudflare deploy, so it must be available in the `Production` environment. `ADMIN_FRONTEND_ORIGINS`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PROJECT_NAME`, and `VITE_API_BASE_URL` may be stored as environment secrets instead of environment variables if you prefer.

Torznab providers:

- StremThru is used for IMDb searches.
- Bitmagnet is used for keyword searches.

## Usage

### Add to Stremio

1. In Stremio, go to **Settings** → **Add-ons** → **Community**
2. Enter: `http://localhost:3001/YOUR_SECRET_KEY/manifest.json`
3. Replace `YOUR_SECRET_KEY` with a value from your `SECRET_KEYS` env variable

### Test Streams

- Movie by IMDb: `http://localhost:3001/YOUR_SECRET_KEY/stream/movie/tt0133093.json`
- Movie by TMDB: `http://localhost:3001/YOUR_SECRET_KEY/stream/movie/tmdb:603.json`
- TV by IMDb: `http://localhost:3001/YOUR_SECRET_KEY/stream/series/tt0959621:1:1.json`
- TV by TMDB: `http://localhost:3001/YOUR_SECRET_KEY/stream/series/tmdb:1399:1:1.json`

### Admin API

Use the JSON admin API to manage indexed torrents. Requests require a secret key from `SECRET_KEYS`:

```bash
curl \
  -H "Authorization: Bearer YOUR_SECRET_KEY" \
  "http://localhost:3001/api/torrents?imdbCode=tt0133093"
```

Available endpoints:

- `GET /api/torrents/:hash`
- `GET /api/torrents?imdbCode=tt1234567`
- `POST /api/torrents`
- `PUT /api/torrents/:hash`

## Development

```bash
npm run dev:backend       # Start backend development server
npm run dev:frontend      # Start Vite frontend development server
npm run build:backend     # Build backend production bundle
npm run build:frontend    # Build frontend production assets
npm run test              # Run backend lint and tests
npm run lint:backend      # Check backend code quality
npm run lint:frontend     # Check frontend code quality
npm run format            # Auto-format backend code
```

## Project Structure

- `apps/backend/src/provider/` - Torrent source integrations (EZTV, TPB, YTS, etc.)
- `apps/backend/src/service/` - Core business logic (search, indexing, filtering)
- `apps/backend/src/api/` - Backend JSON API routes and middleware
- `apps/backend/src/model/` - Data models
- `apps/backend/src/client/` - External API clients
- `apps/backend/test/` - Test suites
- `apps/frontend/src/` - React + Vite admin frontend
