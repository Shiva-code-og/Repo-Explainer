# Repo Explainer

Open a public GitHub repository, ask questions about its implementation, and inspect the excerpts behind each answer. The workspace includes suggested questions, refresh controls, commit-specific GitHub links, and browser-local conversation history.

The backend combines Tree-sitter symbols and overlapping source windows for JavaScript and TypeScript. It also indexes Markdown, common project manifests, and text windows for Python, Go, Rust, Java, C#, Ruby, PHP, and SQL. The server indexes and searches excerpts using local code-aware vectors. Gemini generates explanations when available. If it is unavailable, the app still returns matching code excerpts.

## Local development

Prerequisites are Node.js 22 or newer and Git. A Gemini API key is optional. Copy `backend/.env.example` to `backend/.env` if you want to configure Gemini or persistent index storage.

Run the backend and frontend in separate terminals.

```sh
cd backend
npm ci
npm start
```

```sh
cd frontend
npm ci
npm start
```

Open `http://localhost:3000`. The development frontend uses `http://localhost:5000/api` by default.

## Production deployment

Build the frontend with `npm ci` and `npm run build` from `frontend`. Install backend dependencies with `npm ci --omit=dev` from `backend`. Start the backend with `NODE_ENV=production` and the environment variables below. Express serves the frontend build and API from the same origin. Run `npm start` from the backend directory so dotenv can read `backend/.env` if you use a file.

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | Optional PostgreSQL connection string for persistent indexes via pgvector. Takes precedence over Chroma. |
| `GEMINI_API_KEY` | Optional server-side credentials for AI explanations |
| `GEMINI_CHAT_MODEL` | Optional generation model override |
| `CHROMA_HOST`, `CHROMA_PORT`, `CHROMA_SSL` | Persistent self-hosted Chroma connection |
| `CHROMA_API_KEY`, `CHROMA_TENANT`, `CHROMA_DATABASE` | Chroma Cloud connection, takes precedence over self-hosted Chroma |
| `PORT` | HTTP port, defaults to 5000 |
| `FRONTEND_ORIGIN` | Optional allowed browser origin when serving the frontend separately |

Run one application replica behind a TLS reverse proxy or access gateway. The application shares public-repository indexes across users and relies on the gateway for authentication and per-user rate limits. Set the indexing request timeout to six minutes and give the clone temporary directory a disk quota. The process admits one indexing request and four queries concurrently. Use `GET /health` for liveness and `GET /ready` to check index storage. Without PostgreSQL or Chroma configured, the process keeps up to six recently used repository indexes in memory. Restarts clear those indexes. Open the repository again to rebuild its index.

Indexing uses a shallow default-branch clone and skips hidden paths, symlinks, common generated directories, and files over 256 KiB. It rejects repositories above 15,000 scanned entries or 1,500 excerpts. A successful build publishes the new generation together with its commit SHA. Refreshes keep the previous generation available to requests already reading it. Monitor Chroma storage and prune inactive generations during a maintenance window with the application stopped. Keep records whose `generation` equals the active value in collection metadata.

Open previously indexed repositories again to build an index with local vectors. When Gemini is configured, the server sends the question and matching excerpts to Gemini. Recent conversations are stored in the current browser and can be removed with **Clear chat**.

### Persistent indexes on Render with Neon

1. Create a Neon Postgres database. Copy the pooled connection string from **Connect**.
2. Set it as `DATABASE_URL` in the Render backend service's **Environment** tab and redeploy. Use a database role that can enable `vector` and create the app tables.
3. Check `/ready`, then open a repository to build its first persistent index. Existing in-memory indexes are rebuilt on demand.

The backend creates its tables and enables pgvector when it first connects. It stores local vectors, source excerpts, and the indexed commit together. Successful Gemini answers are cached in memory per question and index generation. Quota errors still return code excerpts and are eligible for a later retry.

## Verification

```sh
cd backend
npm test
```

From the frontend directory, run `npm test -- --watchAll=false` and `npm run build`. The existing `backend/test-pipeline.js` additionally exercises a live public clone and Gemini using configured credentials.
