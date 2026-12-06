---
name: release-check
description: Check a release of the TweakUI plugin before merging its release/X.Y.Z branch - build the zip, install it in WebODM through Administration > Plugins as a user would (and on WebODM's Windows app), and check it live.
---

# Release check

On the `release/X.Y.Z` branch, with the version in `tweakui/manifest.json`, `CHANGELOG.md` and `README.md` updated
and committed.

1. **The tests** (the `test` skill), including WebODM's `app.tests.test_plugins`, on 4.1.1 and 3.3.2.
   **The selector check** on each stack: `TW_USER=... TW_PASSWORD=... npm run selector-check` (and `TW_BASE=
   http://localhost:8006` for 3.3.2). Every selector found, exit 0 (`ortho_export.dsm` needs a task with a Surface
   Model on that stack: 3.3.2 has none, so import one, a zip of a 4.1.1 task's `odm_orthophoto/odm_orthophoto.tif`
   and `odm_dem/dsm.tif`, as the `live-check` skill imports, and run the check again with
   `TW_TASK=<project>/<task>`, reading only `ortho_export`'s lines; then delete the project and its upload); a missing one means that feature's script needs updating for that WebODM, and a CHANGED Leaflet that `map_tiles.js`'s overrides need checking. Run it too when WebODM releases a new version, against a stack of that version.
2. **The zip:** `dev/package.sh`. Check its listing: one root folder `tweakui/` with `manifest.json`, `plugin.py`,
   `LICENSE`; no `tests/`, `public/__tests__/`, `node_modules` or `__pycache__`. Note the sha256.
3. **WebODM without the mounted plugin:** first save TweakUI's data stores (`PluginDatum` rows whose key starts
   with `tweakui`, dumped as JSON through `manage.py shell` in `tw-webapp`), to put back in step 6. Then `TW_PLUGIN_DIR=<an empty folder in the scratchpad> dev/webodm.sh up
   --force-recreate webapp worker` (4.1.1), and wait for http://localhost:8005 to answer. TweakUI's changes are gone.
   WebODM logs "Cleaned [tweakui] plugin from database": only its row in the plugin list, not its data stores
   (users' settings and themes are kept). Ask the user first: this restarts their 4.1.1 stack.
   If `/webodm/app/media/plugins/tweakui` exists (the mounted copy's Tile Cache keeps its tiles there), the upload
   is refused ("already exist"): WebODM installs an uploaded plugin in that folder. Move it aside in `tw-webapp`
   (`mv /webodm/app/media/plugins/tweakui /webodm/app/media/tweakui-tilecache-aside`) and back after step 6.
4. **The upgrade rehearsal, then the new zip as a user gets it:** log in as the dev admin (the `live-check` skill).
   In Administration > Plugins, upload the last published zip, from the GitHub release (`gh release download
   v<last> -p 'tweakui-*.zip'`, its sha256 checked against `directory.json`), not `dist/`, whose zip of that version a
   later dev build may have overwritten. With it, write state through its own API: a theme of one's own (the theme
   setting takes `own:<id>`), that theme published, some settings changed, a feature withheld (`access`). Read it all
   back (settings, themes, published, access). Upload the new zip with `upgrade=1`, as the directory's Update does (the
   dev server reloads at once); then `docker restart tw-webapp tw-worker`, as WebODM asks. Read the state again:
   everything the last version saved is unchanged, and only the new settings are added, at their defaults.
5. **Live check on the installed copy:** `node dev/sweep.js http://localhost:8005 USER PASSWORD <scratch folder>`
   opens every page TweakUI touches with every feature on, at desktop and phone width; look at its screenshots too,
   then check anything new in this release by hand (the `live-check` skill). Expected (the sweep leaves them out): a 404 for a
   thermal task's thumbnail on the Dashboard (WebODM's own) and a POST to a task's `3d/scene` (WebODM's 3D view saves its
   view when it changes).
6. **Leave it as found:** remove the installed plugin in Administration > Plugins (its row's delete link,
   `/admin/app/plugin/tweakui/delete/`), then `dev/webodm.sh up --force-recreate webapp worker` without
   `TW_PLUGIN_DIR` to mount `tweakui/` again; move the Tile Cache folder back; replace the `tweakui` data store rows
   with those saved in step 3, and compare them.

7. **WebODM's Windows app**, if the user runs it (ask): start the relay (the `live-check` skill), open `/`, then
   upgrade TweakUI with the zip as the plugin directory's Update does: a POST of the zip to
   `/admin/app/plugin/actions/upload/` with the fields `upgrade=1`, `json=1` and the page's CSRF token (Load Plugin
   refuses a plugin already installed). Ask the user to restart WebODM, then check that Administration > Plugins lists
   the new version and check live what differs there (the `live-check` skill). Leave the new version
   installed; stop the relay by its PID.

Then merge the release branch into `main` and tell the user: the zip and its sha256, the tag to make
(`vX.Y.Z`), where to attach the zip (the GitHub release), and the `directory.json` entry for WebODM-Plugins.

**Order (the user's rule):** the GitHub release is published, and its zip's URL downloads with the sha256 above,
before the directory entry is pushed to the user's fork or its pull request opened. A directory entry merged first
sends every Update in WebODM to a 404. Check with `curl -sL <url> | sha256sum` before pushing the entry branch.
