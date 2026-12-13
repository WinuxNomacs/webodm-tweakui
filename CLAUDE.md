# CLAUDE.md

What Claude needs to know to work on TweakUI, a WebODM plugin of interface enhancements. General working rules
(branches, phases, testing) live in the user's own CLAUDE.md; this file holds what is specific to this repository.
It is committed and public: nothing private, nothing true only on one machine. Keep it short; edit in place.

## Rules for this repository

- **The plugin is `tweakui/`**: the released zip has that folder as its single root. Dev tools (`dev/`,
  `package.json`, `eslint.config.mjs`, `ruff.toml`, `requirements-dev.txt`) stay outside it.
- **Official plugin rules only**: the guide (https://docs.webodm.org/plugin-development-guide, also
  `ignored/WebODM-Docs`) and `ignored/WebODM-Plugins/guidance/index.md`:
  - Extension points are only those of `app/plugins/plugin_base.py` (`include_js_files`, `include_css_files`,
    `build_jsx_components`, `main_menu`, `app_mount_points`, `api_mount_points`, data stores,
    `get_dynamic_script`, and from 4.1.0 `admin_menu` and `settings_button_url`, which an older WebODM never calls:
    a hook newer than 3.3.2 has a fallback there, as `main.js`'s Administration link) and the `PluginsAPI` hooks in `app/static/app/js/classes/plugins/` (`App.ready`,
    `Dashboard.*`, `Map.*`, `ModelView.addActionButton`, `SharePopup.addLinkControl`, `Workers.*`). No Django
    models or migrations (data goes in the plugin's data stores).
  - **No changes to WebODM itself.** A feature that needs a hook WebODM lacks is reported to the user first;
    a pull request to WebODM is made only after the user approves that specific change.
  - No hard-coded colours: WebODM's theme variables (`app/templates/app/theme.css`). Look like the rest of
    WebODM, work on mobile, vanilla code over libraries (Python modules only from WebODM's `requirements.txt`;
    psutil isn't one, so `performance.py` reads `/proc` on Linux and the Windows API through ctypes),
    async work through `run_function_async` (`app/plugins/worker.py`).
  - The manifest says `"experimental": true` until the user decides otherwise; licence AGPL-3.0.
  - The guide's "no tests unless asked" does not apply: the user's rules ask for tests.
- **WebODM 3.3.2 to 4.1.1**: 3.3.2 is Python 3.9, Django 2.2, DRF 3.13, Postgres 9.5 with PostGIS; 4.0.0 to 4.1.1
  are Python 3.14, Django 5.2, DRF 3.18, Postgres 18 without GIS. The plugin's code runs unchanged on all: Ruff
  targets py39 (the oldest), and every change is tested on the 3.3.2 and 4.1.1 stacks before a merge (4.0.0 differs
  from 4.1.x only in lacking its plugin hooks, where it takes 3.3.2's path; 4.1.1 adds no-cache headers on every
  response without one and streams the textured model).
- **Never push and never tag.** A pushed `v*` tag publishes the docs site (`.github/workflows/docs.yml`, which
  also runs by hand); no other workflow runs. A release: Claude prepares a `release/X.Y.Z` branch (manifest
  version, `CHANGELOG.md`, `README.md`, `docs/`), builds the zip with `dev/package.sh`
  (`dist/tweakui-X.Y.Z.zip` and its sha256), runs the `release-check` skill and merges; the user tags `vX.Y.Z`,
  attaches the zip to the GitHub release and adds `{url, sha256}` to WebODM-Plugins' `directory.json`. **The release is
  published first** (its zip downloads with the sha256 given): a directory entry merged before it sends every
  Update to a 404 (the user's rule, 2026-12-06).
- **`public/` is served by `plugin.py`'s `public_file`**, the last app mount point (Django's static serve with
  `Cache-Control: no-cache`; WebODM 4.1.1 sends `no-store` otherwise, and browsers refetched every script): a new
  mount point goes before it.
- **Settings are per user and declared once**, in `tweakui/features.py`: a setting's name, default (a new tweak is
  off), category and group, label, description, preview and scripts. The defaults (`settings.DEFAULTS`), the settings
  page's checkboxes and number settings (`templates/settings.html`, one loop) and the scripts on every page (`plugin.py`) come from it.
  Page scripts read `window.TweakUI.settings` (`/plugins/tweakui/settings.js`, a view, loaded first) and use the
  helpers of `public/core.js` (loaded next): a feature starts through `TweakUI.feature`, wraps every callback it
  gives WebODM or the page in `TweakUI.guard`, and lists the WebODM elements it relies on in `SELECTORS` at its top.
  `docs/adding-a-tweak.md` (with `CONTRIBUTING.md`) is the guide for outside developers, with a worked example: a
  change to `features.py`, `core.js` or the scripts' pattern updates it on the same branch.
- **`README.md` is the plugin's overview, `docs/` its documentation** (VitePress, a page per settings category,
  published to GitHub Pages by `.github/workflows/docs.yml` on a `v*` tag or by hand): a feature change updates
  its docs page, the README's one-line summary if it changes, and retakes its screenshot (`npm run screenshots`),
  on the same branch.
- **Names in the UI are in Title Case**: headings, buttons, menu items and setting names ("My Themes", "New Theme",
  "Configured Option Counts"); descriptions and messages are sentences. Renaming one is a `grep` across
  `tweakui/` (scripts, CSS and Python comments), `__tests__/`, `docs/` (its heading's anchor and every link to it),
  `dev/screenshots.js` and `CHANGELOG.md`'s Unreleased lines; keep element ids the scripts link to unchanged.
- Planned in `upcoming-changes.md`; new requests arrive in `new.md` (untracked).

## Dev environment

- `ignored/WebODM` is a checkout of https://github.com/WebODM/WebODM (ignored by git), at the commit the pinned
  image was built from (tag `v4.1.1`), and `ignored/WebODM-3.3.2` a worktree of it at `v3.3.2`
  (`git -C ignored/WebODM worktree add ../WebODM-3.3.2 v3.3.2`). The dev servers run those checkouts, so a branch
  checked out there (a PR to WebODM) is live. `ignored/WebODM-Docs` is https://github.com/WebODM/Docs and
  `ignored/WebODM-Plugins` https://github.com/WebODM/WebODM-Plugins (the directory and its guidance).
- `dev/webodm.sh up | down | logs [service] | ps` runs WebODM 4.1.1 in dev mode with `tweakui/` mounted as
  `/webodm/coreplugins/tweakui`, on http://localhost:8005, containers `tw-webapp`, `tw-worker`, `tw-db`,
  `tw-broker`, `tw-node-odx-1`, project and volumes `webodm-tweakui`, so it runs beside other WebODMs (ports
  8000–8004 are other plugins' stacks). `TW_WEBODM=3.3.2 dev/webodm.sh ...` runs 3.3.2 alike on
  http://localhost:8006, containers `tw3-*`, project and volumes `webodm-tweakui-332`. Each version's images are
  pinned by digest in `dev/webodm.sh`. Both stacks' processing node uses the GPU when the machine has one Docker can
  use (`TW_GPU=auto`, the default: WebODM's `nodeodx:gpu` image with the GPU reserved, `dev/compose.gpu.yml`);
  `TW_GPU=0` runs it on the CPU.
- **`tweakui/` is mounted live**, and both servers reload on every save. A Python file saved with an error, even
  for seconds, makes 3.3.2 (Django 2.2) drop the plugin: `/plugins/tweakui/` answers 404 until that stack is
  restarted, which only the user does. An undefined name 500s the pages that use it. So check a Python change
  with Ruff on a scratch copy before it lands in `tweakui/`, and have a scripted edit assert that every
  replacement matched before writing anything (or use an editor's exact replace).
- In Docker the web container sees only its own processes (`tw-webapp` lists about a dozen); the processing
  node's work runs in `tw-node-odx-1`. CPU, memory and disk counters are the machine's (Docker's VM on Windows and
  macOS).
- The first start runs WebODM's dev setup (npm install, webpack, migrations) for several minutes before the server
  answers. The startup log then shows `Registered [coreplugins.tweakui.plugin]`.
- **WebODM's native Windows app** (4.1.0), when the user runs it: `node dev/windows-relay.js` makes it
  http://localhost:8007 from WSL (stop the relay by its PID afterwards). It runs in single-user mode (opening `/`
  logs in as its admin: scripts open `/` first and use the login form only where that leaves them logged out) and
  desktop mode (no header bar: the Theme and Units menus go in the side menu, `window.TweakUI.desktop`). Python reads files as cp1252 there unless told
  `encoding="utf-8"`. TweakUI is installed from the zip; a newer one goes in with `upgrade=1` (the `release-check`
  skill), and the user restarts WebODM for Python and template changes: never restart it yourself. Django tests
  don't run there; the Docker 4.1.1 stack covers the same Python, Django and Postgres, but not its GDAL tools
  (3.13 there, 3.8 and 3.4 in the stacks): an export's GDAL commands are checked there too.
- Host tools: `uv venv --python 3.9 .venv && uv pip install -r requirements-dev.txt` (Django and DRF for the IDE,
  Ruff); `npm install` (Jest, ESLint, Playwright). VSCode: interpreter `.venv`, `ignored/WebODM` on Pylance's
  extra paths (local `.vscode/settings.json`).

## Tests and checks

The `test`, `live-check` and `release-check` skills in `.claude/skills` have the steps.

- Django: `docker exec -w /webodm tw-webapp python manage.py test --noinput coreplugins.tweakui.tests.test_tweakui`
  (4.1.1) and, before a merge, the same in `tw3-webapp` (3.3.2). One run at a time per stack: a stack's runs share
  its test database (the two stacks' are separate).
- Jest: `npm test` at the repo root (jsdom). ESLint: `npm run lint -- tweakui dev` (the scripts in `public/` are ES5).
- Screenshots: `TW_USER=... TW_PASSWORD=... npm run screenshots [-- name ...]` (`dev/screenshots.js`, the 4.1.1 dev
  server, or `TW_BASE`) retakes `tweakui/public/previews/<name>.webp`, the settings' previews and the docs' images.
  A feature change that changes what a shot shows retakes it; a new feature gets a shot in its list. Shots are public:
  none may show where the data was flown (the hybrid basemap's labels are dropped by `noPlaceNames`, Map Search types
  `LANDMARK`); check a new map shot for street names, addresses and coordinates before committing it.
- Docs: `npm run docs:build` (fails on a dead link); `npm run docs:dev` serves them with live reload.
- Selector check: `TW_USER=... TW_PASSWORD=... npm run selector-check` (`dev/selector-check.js`, `TW_BASE` as for
  screenshots) reports each script's `SELECTORS` missing from WebODM's pages, and a Leaflet other than `map_tiles.js`'s
  `LEAFLET`; run by `release-check` and when WebODM
  releases. A script with selectors needs its page in that file's `WHERE` (a Jest test checks).
- Ruff: `.venv/bin/ruff check .`
- Live checks: headless Playwright (Node) against http://localhost:8005 (4.1.1) and http://localhost:8006 (3.3.2)
  with a dev account from the user. Expected console error in dev mode: `localhost:35729/livereload.js` refused
  (WebODM's pages ask for that port; these stacks map livereload to 35734/35735).
- WebODM's Django CSRF check applies to a plugin's API (WebODM routes it through a plain Django view): a POST,
  PATCH or DELETE needs the session's CSRF token even with basic or JWT authentication.
