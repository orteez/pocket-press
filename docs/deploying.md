# Deploying

PocketPress ships as one container image. The repo holds no hosting config, and no secrets.

## Build and run

```sh
docker build -t pocketpress .
docker run -p 8080:8080 pocketpress
```

The root `Dockerfile` builds the writer app (`apps/writer`) and runs the API (`apps/api`, Node 22). The API serves `/api/*` and the writer's files from the same origin. Point your host's health check at `GET /api/status`.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8080` in the image (`8787` in dev) | Port the server listens on |
| `DATABASE_URL` | unset | Postgres connection string. **The Postgres store isn't implemented yet:** setting this stops the server at startup rather than silently using memory. |
| `WRITER_DIST` | `apps/writer/dist` | Where the built writer app is. Without it, only the API is served. |

## Test mode: no database

Without `DATABASE_URL` the server keeps drafts **in memory**. This is for testing only:

- Every draft on the server is lost when the process restarts, redeploys, or is stopped for being idle.
- The server logs a warning at startup, and `/api/status` reports `"storage": "memory"`.
- The writer shows a yellow "Test mode, no database" banner the whole time.
- Each device keeps its own copy in the browser and re-uploads it when it finds the server has lost the draft. That copy is per browser, so don't rely on it either.
- Run a single instance: two instances would each have their own memory.

## Secrets

Keep host credentials and deploy tokens in your host or CI secret store, never in the repo. Runtime secrets (`DATABASE_URL`, later email and AI provider keys) go in as host secrets or environment variables, not into the image.

## Running a public instance

The MIT license covers the code, not the PocketPress name: if you run a public instance, use your own name and domain.
