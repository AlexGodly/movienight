# Movie Night backend

Runs as a Neon Function (`movienight`) in the Neon project "Movie Night".

- `src/index.mjs`: the API source (logins, permissions, actions, change log with undo/redo)
- `server.mjs`: bundled build of the source (`esbuild src/index.mjs --bundle --minify --platform=node --format=esm`)
- `loader.mjs`: the small function actually deployed to Neon. It downloads `server.mjs` from this repo at a pinned commit and checks its SHA-256 before running it (env `CODE_URL`, `CODE_SHA256`).
