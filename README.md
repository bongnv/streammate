# streammate
A Stremio addon for streaming torrents

## Quick Start

```bash
npm install
cp .env.example .env
# Edit .env and add SCRAPINGANT_API_KEY and TORBOX_API_TOKEN
docker-compose up -d
npm run dev
```

## Usage

**Add to Stremio:**
```
http://localhost:3000/my-secret-key/manifest.json
```

**Test streams:**
- Movie: `http://localhost:3000/my-secret-key/stream/movie/tt0133093.json`
- TV: `http://localhost:3000/my-secret-key/stream/series/tt0959621:1:1.json`

Replace `my-secret-key` with your SECRET_KEYS from `.env`
