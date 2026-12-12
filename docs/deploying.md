# Deploying

The repo is open source; the official instance is just one deployment of it. Everything needed to run your own is in the repo, and nothing secret is.

## What's in the repo

- `Dockerfile`: builds `apps/writer` and serves it with nginx on port 8080. It runs anywhere that runs containers.
- `fly.toml`: the **official instance's** Fly.io config (`app = "pocketpress"`). It holds no secrets: app name, port, health check and machine size only.

## The official instance (maintainers)

- Deploys go to the Fly.io app `pocketpress`. A deploy token for that app is the only credential, and it never goes in the repo:
  - locally: `fly deploy` with `fly auth login`, or
  - from automation: a token from `fly tokens create deploy -a pocketpress`, stored as a secret in that system (e.g. a GitHub Actions repository secret `FLY_API_TOKEN`). Use a deploy token scoped to the app, not an org token.
- Runtime secrets (database URL, email and AI provider keys, once the API exists) go in with `fly secrets set`, never in `fly.toml` or the image.
- Automated deploys run only from this repository's `main`. Forks and pull requests from forks can't read the repo's secrets, so they can't deploy the official app.

## Your own instance (forks and self-hosting)

Fly.io app names are global, so pick your own:

```sh
fly launch --copy-config --name <your-app-name> --no-deploy   # rewrites `app` in your fly.toml
fly deploy
```

Or keep the file as it is and pass the name each time: `fly deploy -a <your-app-name>`.

Elsewhere, build and run the image directly:

```sh
docker build -t pocketpress-writer .
docker run -p 8080:8080 pocketpress-writer
```

If you run a public instance, use your own name and domain: the MIT license covers the code, not the PocketPress name.
