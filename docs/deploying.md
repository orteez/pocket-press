# Deploying

The writer app ships as a container image. The repo holds no hosting config, and no secrets.

## Build and run

```sh
docker build -t pocketpress-writer .
docker run -p 8080:8080 pocketpress-writer
```

The root `Dockerfile` builds `apps/writer` (a static Vite PWA) and serves it with nginx on port 8080. Any host that runs containers can serve it. Point its health check at `GET /`.

## Secrets

Keep host credentials and deploy tokens in your host or CI secret store, never in the repo. Runtime secrets (database URL, email and AI provider keys, once the API exists) go in as environment variables or host secrets, not into the image.

## Running a public instance

The MIT license covers the code, not the PocketPress name: if you run a public instance, use your own name and domain.
