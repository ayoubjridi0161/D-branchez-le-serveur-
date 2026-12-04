# Museum P2P

Museum P2P is a room-based collaborative museum. Visitors can share PDF files and collaboratively edit game articles in real time. Each room has its own document and peer network; Grand Hall is the shared hub for room listings and the global leaderboard.

The project has two parts:

- **Frontend (`museum-p2p/`)** — React, TypeScript, and Vite. It stores shared documents locally and synchronizes them directly between peers using Yjs and WebRTC.
- **Authentication API (`server/`)** — Express and SQLite/libSQL. It creates accounts and signs login tokens. Museum documents, votes, files, and game edits do not pass through this API.

## Requirements

- Node.js **20.19+** or **22.12+** and npm.
- A modern browser with IndexedDB, Web Crypto, and WebRTC support.
- Internet access for peer discovery and connections.

## Run locally

Start the API and frontend in separate terminals from the project root.

### 1. Configure and start the API

```powershell
cd server
Copy-Item .env.example .env
npm install
npm run keygen
```

`npm run keygen` prints a `JWT_PRIVATE_KEY=...` line. Replace the placeholder `JWT_PRIVATE_KEY` value in `server/.env` with that line. Keep the key private and do not commit `.env`; using a fixed key lets existing login tokens remain valid after an API restart.

Then start the API:

```powershell
npm run dev
```

The API listens at `http://localhost:8787`. It uses the local SQLite database at `server/data/museum.db` by default. Check that it is running at `http://localhost:8787/health`.

### 2. Start the frontend

In a second terminal, from the project root:

```powershell
cd museum-p2p
npm install
npm run dev
```

Open the Vite URL shown in the terminal (normally `http://localhost:5173`). The frontend uses `http://localhost:8787` for the API by default, so no frontend environment file is needed for local development. Create `museum-p2p/.env` and set `VITE_API_URL` if the API is hosted elsewhere; add the frontend origin to the API's `CORS_ORIGINS`.

Create an account or browse as a guest, then create or join a room. The frontend remains connected to Grand Hall for shared room information.

## Useful commands

Run these from the corresponding folder:

| Folder | Command | Purpose |
|---|---|---|
| `server/` | `npm run dev` | Start the API in watch mode |
| `server/` | `npm start` | Start the API |
| `server/` | `npm test` | Run API tests |
| `server/` | `npm run keygen` | Generate an ES256 signing key |
| `museum-p2p/` | `npm run dev` | Start the frontend |
| `museum-p2p/` | `npm run build` | Type-check and build the frontend |
| `museum-p2p/` | `npm run preview` | Preview the production build |
| `museum-p2p/` | `npm run lint` | Lint the frontend |

## Project layout

```text
server/       Express authentication API and tests
museum-p2p/   React/Vite frontend
```

The frontend repository also contains `D-branchez-le-serveur-backend` as a Git submodule. To fetch it when cloning `museum-p2p` directly, run this from `museum-p2p/`:

```powershell
git submodule update --init --recursive
```

## Configuration

The backend reads `server/.env`. Common settings include:

- `PORT` — API port; defaults to `8787`.
- `DATABASE_URL` — defaults to `file:./data/museum.db`; production can use a Turso `libsql://` URL.
- `JWT_PRIVATE_KEY` — ES256 signing key; required in production.
- `CORS_ORIGINS` — comma-separated frontend origins allowed to call the API.

The frontend reads Vite variables from `museum-p2p/.env`. Set `VITE_API_URL` to the deployed API base URL when it is not `http://localhost:8787`.

For design details and known limitations, see [museum-p2p/docs/KNOWN-LIMITS.md](./museum-p2p/docs/KNOWN-LIMITS.md).
