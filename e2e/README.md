# End-to-end test

`run.sh` proves the plugin in a basic Strapi 5 project, with one command and no key:

```sh
npx playwright install chromium   # once
e2e/run.sh
```

It builds the plugin, packs it as npm ships it (`npm pack`), installs that file into a copy of `e2e/app` (a plain Strapi 5 project: sqlite, an **Episode** collection type with `title` and `audio`), runs `strapi build` and `strapi start` on port 4620, and drives the admin in Chromium with `strapi.spec.mjs`. The first Super Admin and a full-access API token are made at boot by the app's `src/index.js`; the database, uploads, keys and password are new on every run. Everything it starts is stopped at the end; logs and screenshots are in `e2e/.tmp`.

VocalStack is `fake-vocalstack.mjs` on port 4621 by default: the endpoints the plugin calls, answered in the shapes of VocalStack's contract (`test/fakeVocalstack.test.mjs` holds its answers against `@vocalstack/contract`). The plugin reaches it through `@vocalstack/js-sdk`, exactly as it reaches the real one. To run against a real VocalStack instead:

```sh
VOCALSTACK_API_URL=https://api.vocalstack.com VS_API_KEY=vs_key_… e2e/run.sh
```

That makes real transcriptions of `fixtures/episode.mp3` (10 s of speech) in the key's workspace. Strapi on 127.0.0.1 is not reachable from VocalStack, so the plugin sends the file's bytes rather than its link.

CI (`.github/workflows/test.yml`) runs the fake on every push and pull request, and the real one on main when the repository has the secret `VOCALSTACK_API_KEY`. Publishing runs the fake first.

## What it checks

`strapi.spec.mjs` is a plain Node script on the `playwright` library (no test runner). The exit code is 0 only when every step passed.

| Step (`STEPS`) | |
|---|---|
| `settings` | Settings → VocalStack: a wrong key is refused, a pasted `VS_API_KEY` connects, and the key's workspace is reported when VocalStack names one. Skipped when the key comes from `config/plugins` (the page then only says so). |
| `transcribe` | Uploads `AUDIO_FILE` (a fresh copy under a unique name) through the Media Library, creates an Episode with it, clicks **Transcribe** in the VocalStack panel, sees progress, reloads mid-job and sees the job picked back up, waits for done, checks the transcript reads as English, and reads it over REST with `STRAPI_API_TOKEN`. |
| `stop` | **Transcribe again**, then **Stop**: the entry goes back to the first transcript and stays there. With `VS_API_URL`, a third run is stopped on VocalStack's side, as the dashboard would. Needs `transcribe` in the same run. |
| `auto` | With `autoTranscribe: true`, a second upload gets a transcript with no click (saved by the server's poller, with no admin page open). `run.sh` restarts Strapi with `VOCALSTACK_AUTO_TRANSCRIBE=true` for it; `AUTO=0` leaves it out. |

## `run.sh` options

| Variable | |
|---|---|
| `VOCALSTACK_API_URL`, `VS_API_KEY` | Both, for a real VocalStack; neither, for the fake. |
| `STEPS` | Default `settings,transcribe,stop` |
| `AUTO=0` | Skip the `auto` pass |
| `AUDIO_FILE` | Default `e2e/fixtures/episode.mp3`. A short English speech clip (the plausible-English check wants 8+ words). |
| `STRAPI_PORT`, `FAKE_PORT` | Default 4620, 4621 |
| `HEADED=1`, `CHROMIUM_PATH`, `JOB_TIMEOUT_MS` | |

## The spec by itself

Against a Strapi that is already running (the plugin installed, the Episode type, a full-access API token, `autoTranscribe` off for `transcribe`/`stop` and on for `auto`):

```sh
STRAPI_URL=http://localhost:1337 ADMIN_EMAIL=… ADMIN_PASSWORD=… AUDIO_FILE=./clip.mp3 STRAPI_API_TOKEN=… \
  node e2e/strapi.spec.mjs
```

`VS_API_KEY` is the key the `settings` step pastes, `SHOTS_DIR` (default `./e2e-shots`) takes the screenshots, `PLAYWRIGHT_DIR` names a folder that has `playwright` when this repo does not. Strapi rate-limits admin logins (about 5 in 5 minutes; `e2e/app` turns that off); each run logs in once.
