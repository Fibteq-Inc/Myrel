# Myrel docs

The user guide at https://docs.myrel.fibteq.io, built with [Astro Starlight](https://starlight.astro.build).
It covers using Myrel. Running, building and contributing stay in the repository's own docs
(README, `docs/`, CONTRIBUTING); the guide links to them instead of repeating them.

```sh
pnpm --filter @myrel/docs dev       # http://localhost:4321
pnpm --filter @myrel/docs build     # static site in dist/
pnpm --filter @myrel/docs deploy    # build and upload to the myrel-docs Worker (static assets only)
```

Pages are Markdown in `src/content/docs/`; the sidebar is in `astro.config.mjs`.

Write each page for someone using Myrel, not for someone building it: what to do, step by step,
with the exact labels from the app. Only describe what is released.

## Walkthroughs and demos

- `<Walkthrough name="quickstart" steps={[...]} />` (src/components/Walkthrough.astro) is a
  click-through tour. Its screenshots and the spot to click on each one come from
  `scripts/screenshots.mjs` (`src/assets/walkthroughs/<name>/`, `targets.json`); the page only
  gives each step's title and text, one per screenshot.
- `<ArcadeDemo id="..." title="..." />` embeds an [Arcade](https://www.arcade.software) demo
  recorded on Arcade. Nothing loads from Arcade until the reader starts it; on phones it opens
  full screen.

## Deploying with Workers Builds

The `myrel-docs` Worker can deploy on every merge through Cloudflare Workers Builds:

| Setting | Value |
|---|---|
| Root directory | `/` (the repository root, so pnpm installs the workspace) |
| Build command | `pnpm --filter @myrel/docs build` |
| Deploy command | `cd apps/docs && npx wrangler deploy --domain docs.myrel.fibteq.io` |
| Non-production branch deploy command | `cd apps/docs && npx wrangler versions upload` |
| Build watch paths | include `apps/docs/*` |

Node comes from the root `.node-version`. The domain is passed on the command line rather than in
`wrangler.jsonc`, so a self-hosted copy does not try to claim it.

## Screenshots

The pictures in `src/assets/screenshots/` come from a local Myrel filled with made-up data, so they
never show a real project. `scripts/screenshots.mjs` plays the model and the computer itself: the
coordinator's model is a scripted OpenAI-compatible server and the thread agent is a fake
myrel-runner that answers through Myrel's tools.

1. Set up the local stack as in the README's quick start, and in `apps/api/.dev.vars` point the
   model at the script's fake:

   ```sh
   LLM_PROVIDER=openai
   LLM_BASE_URL=http://localhost:9911/v1
   LLM_MODEL=claude-sonnet-5-5
   OPENAI_API_KEY=docs-screenshots
   ```

2. Run `pnpm dev` from the repository root (or the API with `wrangler dev --enable-containers=false`
   if Docker is not running).
3. Run `pnpm --filter @myrel/docs screenshots`. It uses Playwright's Chromium when installed
   (`pnpm --filter @myrel/docs exec playwright install chromium`), else your installed Chrome.

Each run signs up a new made-up user, so the local database can be reused. After a UI change,
run it again and commit the new pictures with the change.

The README's GIF (`docs/images/demo.gif`) comes from the same setup: `pnpm --filter @myrel/docs
demo-gif` plays an ask on the home page, from the home coordinator's proposal to a resolved thread,
records it and writes the GIF with sharp. Set `MYREL_WEB` when the web app is not on
`http://localhost:5173`.

`docs/images/demo-mobile.gif` is the same story in the mobile app, recorded from its web build at a
phone's size. That build is only for the recording: add `react-native-web` to `apps/mobile` without
committing it, stand in for push and the keychain with untracked `src/lib/push.web.ts` and
`src/lib/platform.web.ts` (no-op push; the keychain store replaced by the plain one), run
`EXPO_PUBLIC_MYREL_SERVER=<address> npx expo start --web`, and serve the app and `/api` from that
one address (a small proxy will do). Then run the script with `MYREL_MOBILE=<address>`.
