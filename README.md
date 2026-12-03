# Débranchez le serveur ! — P2P museum (Nuit de l'Info 2026)

The guestbook of the 2046 museum, synced **browser to browser** (Yjs + Trystero/WebRTC, IndexedDB persistence).
The only server is a small auth API that signs identities peers can verify on their own.

```
/                    React + Vite frontend (P2P)        → npm install && npm run dev   (:5173)
/server              Express auth API + SQLite/Turso    → see server/README.md         (:8787)
docker-compose.yml   docker compose up --build                  (API only)
                     docker compose --profile web up --build    (API + frontend)
render.yaml          free deployment of the API (Render + Turso)
```

Frontend env: `VITE_API_URL` (API URL, e.g. `http://localhost:8787`).
