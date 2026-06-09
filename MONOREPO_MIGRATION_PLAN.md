# Streammate Monorepo Migration Plan

## Decisions

- Repository shape: monorepo.
- Backend: existing Hono/TypeScript application.
- Frontend: React + Vite.
- Frontend deployment: separate deployment to Cloudflare.
- Backend deployment: separate from frontend.
- Admin UI: replace current EJS admin pages.
- Authentication: users enter a secret key in the frontend; frontend stores it in `sessionStorage`.
- API authentication: `Authorization: Bearer <secret-key>`.
- API torrent size format: numeric bytes only.
- Frontend torrent size format: accept human-readable input such as `1.4GB`, then convert to bytes before calling the API.
- Initial CRUD scope: manage torrents by hash and IMDb code.

## Target Structure

```text
streammate/
  apps/
    backend/
      src/
      test/
      package.json
      tsconfig.json
      webpack.config.mjs
      jest.config.mjs
      eslint.config.mjs
    frontend/
      src/
      package.json
      vite.config.ts
      tsconfig.json
  package.json
  package-lock.json
  docker-compose.yml
  README.md
```

## Phase 1: Monorepo Foundation

### Goals

- Move the current backend into `apps/backend`.
- Add npm workspaces at the repository root.
- Preserve existing backend behavior before adding frontend or API changes.

### Tasks

- Create `apps/backend`.
- Move current backend files into `apps/backend`:
  - `src`
  - `test`
  - `views`
  - `package.json`
  - `tsconfig.json`
  - `webpack.config.mjs`
  - `jest.config.mjs`
  - `eslint.config.mjs`
  - `prettier.config.mjs`
- Keep root-level infrastructure where appropriate:
  - `docker-compose.yml`
  - `.env.example`
  - `README.md`
  - `LICENSE`
- Convert root `package.json` into a workspace package.
- Add root scripts for backend development, testing, linting, and building.
- Update backend config paths if required after the move.
- Update the GitHub Actions workflow for the new backend workspace path:
  - `.github/workflows/ci.yml`
- Update deployment artifact paths so the backend Azure deployment still packages the built backend app correctly.

### Suggested Root Scripts

```json
{
  "scripts": {
    "dev:backend": "npm run dev -w apps/backend",
    "build:backend": "npm run build -w apps/backend",
    "test:backend": "npm run test -w apps/backend",
    "lint:backend": "npm run lint -w apps/backend"
  },
  "workspaces": [
    "apps/backend",
    "apps/frontend"
  ]
}
```

### Acceptance Criteria

- `npm run dev:backend` starts the backend.
- `npm run test:backend` passes with the backend under `apps/backend`.
- Existing Stremio routes still work.
- Existing GitHub CI still passes after the backend move.
- Existing GitHub deployment workflow still builds and packages the backend for Azure successfully.

## Phase 2: Backend API Authentication

### Goals

- Add bearer-token authentication for `/api/*`.
- Reuse the existing `SECRET_KEYS` environment variable.
- Keep existing Stremio path-based secret-key authentication unchanged.

### Tasks

- Add a new API auth middleware, separate from the current Stremio route authenticator.
- Read the token from `Authorization: Bearer <secret-key>`.
- Return JSON errors for API auth failures.
- Add local development behavior if needed, but avoid bypassing API auth unless explicitly configured.
- Add tests for valid, missing, malformed, and invalid bearer tokens.

### Expected Behavior

```http
Authorization: Bearer my-secret-key
```

- Missing token: `401`.
- Malformed token: `401`.
- Unknown token: `403`.
- Valid token: request proceeds.

### Acceptance Criteria

- `/api/*` routes require a valid bearer token.
- Existing addon routes still use `/:secretKey/...`.
- API auth failures return JSON, not redirects.

## Phase 3: Backend Torrent CRUD API

### Goals

- Replace EJS-backed admin behavior with JSON CRUD endpoints.
- Support torrent management by hash and IMDb code.
- Use numeric byte sizes in the API.

### Endpoints

```http
GET    /api/torrents/:hash
GET    /api/torrents?imdbCode=tt1234567
POST   /api/torrents
PUT    /api/torrents/:hash
```

### API Model

```ts
type TorrentDto = {
  hash: string;
  name: string;
  size: number;
  seeders: number;
  imdbCode: string;
  updatedAt?: string;
};
```

### Tasks

- Add API route module for torrent endpoints.
- Refactor `AdminService` to serve the new JSON API requirements instead of the old EJS/form workflow:
  - return API DTOs with numeric `size` and `seeders` values.
  - accept numeric `size` and `seeders` values for create/update.
  - keep hash and IMDb-code lookup behavior.
  - rename methods where helpful so create/update/upsert behavior is clear.
- Add validation for:
  - 40-character lowercase or uppercase torrent hash.
  - IMDb code format like `tt1234567`.
  - `size` as a non-negative finite number.
  - `seeders` as a non-negative integer.
  - non-empty torrent name.
- Normalize hashes to lowercase before persistence.
- Remove old EJS/form-specific `AdminService` model mapping such as formatted `size` strings and string `seeds`.
- Return consistent JSON response bodies and status codes.

### Suggested Status Codes

- `200`: successful read/update.
- `201`: successful create.
- `400`: invalid request body or query.
- `401`: missing API token.
- `403`: invalid API token.
- `404`: torrent not found.

### Acceptance Criteria

- Torrent can be created, read by hash, listed by IMDb code, and updated through JSON APIs.
- API uses bytes for `size`.
- API never depends on EJS or form parsing.
- Backend tests cover the CRUD service behavior.

## Phase 4: CORS for Separate Frontend Deployment

### Goals

- Allow the Cloudflare frontend to call the backend.
- Allow local Vite development to call the backend.

### Tasks

- Add CORS middleware for `/api/*`.
- Add environment variables:

```env
VITE_DEV_SERVER_PORT=5173
ADMIN_FRONTEND_ORIGINS=https://your-cloudflare-domain.pages.dev
```

Local Vite origins are derived from `VITE_DEV_SERVER_PORT`; deployed frontend origins are configured through `ADMIN_FRONTEND_ORIGINS`.

- Support `OPTIONS` preflight requests.
- Allow headers:
  - `Authorization`
  - `Content-Type`
- Allow methods:
  - `GET`
  - `POST`
  - `PUT`
  - `OPTIONS`

### Acceptance Criteria

- Local Vite frontend can call backend APIs.
- Cloudflare frontend origin can call backend APIs.
- Unconfigured origins are rejected or receive no permissive CORS headers.

## Phase 5: Remove Existing EJS Admin UI

### Goals

- Remove server-rendered admin pages once the JSON API exists.
- Keep backend focused on addon routes and admin APIs.

### Tasks

- Remove old routes:
  - `GET /torrents/:hash/view`
  - `GET /torrents/:imdbCode/list`
  - `POST /torrents/:hash/update`
- Remove `views/listTorrents.ejs`.
- Remove `views/updateTorrent.ejs`.
- Remove `ejs` dependency and related type dependency.
- Update README references to the admin UI.

### Acceptance Criteria

- Backend builds without `ejs`.
- No server-rendered admin routes remain.
- Stremio addon routes remain intact.

## Phase 6: Frontend App Setup

### Goals

- Create a React + Vite frontend under `apps/frontend`.
- Use Mantine as the frontend UI framework.
- Configure it for separate deployment to Cloudflare.

### Tasks

- Scaffold Vite React TypeScript app.
- Install and configure Mantine:
  - `@mantine/core`
  - `@mantine/hooks`
  - `@mantine/form`
  - `@mantine/notifications`
- Add Mantine provider and baseline styles at the application root.
- Use Mantine theme configuration and component props for app styling instead of custom app-level CSS files.
- Add frontend scripts:
  - `dev`
  - `build`
  - `preview`
  - `lint`
- Add `VITE_API_BASE_URL` support.
- Configure Vite dev proxy for local API calls using the backend `PORT` from the root dotenv file.

### Environment

```env
PORT=3001
VITE_DEV_SERVER_PORT=5173
VITE_BACKEND_URL=
VITE_API_BASE_URL=https://your-backend-host.example.com
```

For local development, leave `VITE_API_BASE_URL` blank so the Vite proxy forwards `/api` to `http://localhost:${PORT}`.

### Acceptance Criteria

- `npm run dev -w apps/frontend` starts Vite.
- `npm run build -w apps/frontend` produces a production build.
- Mantine is configured and available to frontend screens.
- Frontend can be configured for Cloudflare using `VITE_API_BASE_URL`.

## Phase 7: Frontend API Client and Session Auth

### Goals

- Centralize API calls.
- Store the user-entered secret key in `sessionStorage`.
- Send the secret key with each API request.

### Tasks

- Add session key helpers:
  - `getSecretKey`
  - `setSecretKey`
  - `clearSecretKey`
- Add typed torrent API client:
  - `getTorrentByHash`
  - `listTorrentsByImdbCode`
  - `createTorrent`
  - `updateTorrent`
- Add shared error handling for `401`, `403`, `404`, and validation errors.
- Add size conversion utilities:
  - human-readable string to bytes.
  - bytes to human-readable string.

### Acceptance Criteria

- Secret key persists only for the current browser session.
- All API calls include `Authorization: Bearer <secret-key>`.
- Frontend can recover cleanly from invalid or expired secret key state.

## Phase 8: Frontend Screens

### Goals

- Replace the old EJS admin pages with a usable React admin UI.
- Support torrent management by IMDb code and hash.

### Screens

- Secret key entry.
- Search by IMDb code.
- Search by hash.
- Torrent list.
- Torrent detail/edit form.
- Create torrent form.

### Tasks

- Build a compact admin layout suitable for repeated management tasks.
- Prioritize existing Mantine components, forms, tables, modals, notifications, layout primitives, and theme props over custom components or custom styles.
- Provide clear empty states for no search results.
- Validate form input before API calls.
- Convert size input like `1.4GB` to bytes before submit.
- Show formatted byte sizes in list/detail views.
- Provide loading and error states.

### Acceptance Criteria

- User can enter a secret key and manage torrents without server-rendered pages.
- User can search by IMDb code and edit returned torrents.
- User can search by hash and edit the matching torrent.
- User can create a torrent with name, hash, IMDb code, seeders, and human-readable size.

## Phase 9: Root Scripts, Developer Workflow, and CI Deployment

### Goals

- Make local development easy from the repository root.
- Keep backend and frontend scripts independently runnable.
- Keep backend CI/deployment working after the monorepo split.
- Add frontend CI deployment to Cloudflare.

### Tasks

- Add root scripts:
  - `dev:backend`
  - `dev:frontend`
  - `build:backend`
  - `build:frontend`
  - `test:backend`
  - `lint:backend`
  - `lint:frontend`
- Optionally add a combined `dev` script using a process runner such as `concurrently`.
- Update GitHub CI to run backend and frontend checks:
  - backend lint/tests/build
  - frontend lint/tests/build
- Add a production backend build/deployment path that:
  - builds and packages only `apps/backend`
  - injects `ADMIN_FRONTEND_ORIGINS` from the `Production` GitHub environment into the backend bundle
  - deploys the backend artifact to Azure
- Do not read deployed frontend CORS origins from backend runtime environment settings.
- Add a production Cloudflare frontend build/deployment path that:
  - builds `apps/frontend`
  - injects `VITE_API_BASE_URL` from the `Production` GitHub environment for the deployed backend API
  - deploys the built frontend artifact to Cloudflare
  - runs only on the intended deployment branch/environment
- Add required GitHub `Production` environment secrets or variables for Cloudflare deployment:
  - `ADMIN_FRONTEND_ORIGINS`
  - `CLOUDFLARE_API_TOKEN`
  - `CLOUDFLARE_ACCOUNT_ID`
  - `CLOUDFLARE_PROJECT_NAME`
  - `VITE_API_BASE_URL`
- Update README with local development commands.

### Acceptance Criteria

- Backend and frontend can be run independently.
- Root commands document the main workflows.
- New contributors can start both apps from README instructions.
- GitHub CI validates backend and frontend changes.
- Existing backend deployment still succeeds from the monorepo layout.
- Frontend deployment publishes the Vite build to Cloudflare from CI.
- Cloudflare deployment uses CI-provided environment values instead of hardcoded backend URLs.

## Phase 10: Documentation and Deployment Notes

### Goals

- Update project documentation to match the new architecture.
- Document Cloudflare frontend deployment requirements.
- Document backend API configuration.

### Tasks

- Update README project structure.
- Update Quick Start.
- Document required backend env vars:
  - `PORT`
  - `SECRET_KEYS`
  - `VITE_DEV_SERVER_PORT`
  - `ADMIN_FRONTEND_ORIGINS`
  - `DB_CONN_STRING`
  - `DB_NAME`
  - existing provider API keys
- Document required frontend env vars:
  - `VITE_BACKEND_URL`
  - `VITE_API_BASE_URL`
- Document the security model:
  - secret key is entered by the user.
  - key is stored in `sessionStorage`.
  - key is visible to the browser while the session is active.
  - this is an admin passkey model, not hidden server-side auth.

### Acceptance Criteria

- README reflects the monorepo.
- Deployment instructions cover separate frontend/backend deployments.
- Old `/admin` or EJS admin references are removed or replaced.

## Phase 11: Verification

### Goals

- Confirm behavior is preserved for Stremio users.
- Confirm admin CRUD works through the new API and frontend.

### Backend Verification

- Run backend lint and tests.
- Run backend build.
- Test existing routes:
  - `/:secretKey/manifest.json`
  - `/:secretKey/catalog/...`
  - `/:secretKey/stream/...`
  - `/:secretKey/download/...`
- Test new API routes with valid and invalid bearer tokens.

### Frontend Verification

- Run frontend lint.
- Run frontend build.
- Run frontend locally with backend proxy.
- Verify:
  - secret key entry.
  - search by IMDb code.
  - search by hash.
  - create torrent.
  - update torrent.
  - invalid secret key handling.

### Acceptance Criteria

- Backend tests pass.
- Backend build passes.
- Frontend build passes.
- Existing addon behavior is not regressed.
- New admin workflow works end to end.
