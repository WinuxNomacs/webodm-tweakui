---
name: live-check
description: Check a UI change in a real headless browser against the plugin's dev servers (WebODM 4.1.1 on http://localhost:8005, 3.3.2 on http://localhost:8006, and WebODM's Windows app through dev/windows-relay.js on http://localhost:8007), then remove whatever the check created. Use after building or fixing anything visible.
---

# Live browser check

## Login

The change is checked on 4.1.1 (http://localhost:8005); before a merge of anything visible, also on 3.3.2
(http://localhost:8006, `TW_WEBODM=3.3.2 dev/webodm.sh up`; stop it again if you started it).

Log in at `/login/` with the dev account the user has given for this machine (kept in the project memory, never
in the repo). Without one, ask the user. Never look for credentials or cookies in files, transcripts, the database
or the environment.

### WebODM's Windows app

When the user runs it, also check there what differs from Docker: Python code that reads files or paths, anything
in or near the header or the side menu (desktop mode has no header), and Enhanced Task Details' ODX command. Start
`node dev/windows-relay.js` in the background (http://localhost:8007), read its PID, and stop it by that PID
afterwards. There is no login: open `/` first, which logs the browser in as the app's admin. The installed copy is
the last zip uploaded there, not `tweakui/`: build one with `dev/package.sh` and upgrade it (the `release-check`
skill, step 7); for Python or template changes, ask the user to restart WebODM and wait for them. The instance's
tasks are the user's: use them, create none, and run nothing that writes to them (Compact, Delete).

## Driving the browser

Prefer the Playwright MCP tools (`mcp__playwright__*`) when they are loaded. Otherwise, write a Node script in
the scratchpad that loads Playwright from this repo (`require('<repo>/node_modules/playwright')`), launches
Chromium with `headless: true` and a fresh profile, logs in, and saves screenshots to the scratchpad. Read the
screenshots back to look at them, and read the page's console messages.

## What to check

- The change itself, on the pages it touches (Dashboard, Map, 3D Model view, ...), at desktop and phone widths,
  in the light and the dark theme where colours are involved.
- `html.tweakui` is set, `/plugins/tweakui/core.js`, `main.js` and `main.css` load, and the console has no `TweakUI <feature>:` error (a feature's guarded error).
- The browser console has no new errors.

## Advanced Map Export's engine (its API and worker job)

`python3 dev/export-check.py BASE USER PASSWORD OUTDIR [PROJECT TASK]` runs every kind of export through the API on
WebODM's worker (it turns the account's `ortho_export` on and back as it was) and downloads the files to OUTDIR in
the scratchpad; `dev/export-inspect.py` (its docstring has the `docker run`, with the stack's pinned webapp image
from `dev/webodm.sh`) shows them as GDAL reads them. Check the sizes and resolutions, the CRS (also for JPEG and PNG,
from their `.aux.xml`), `II*` (a classic TIFF) and full-width 16-row strips for GeoTIFF (CAD), white or a clear alpha
outside an area, and the zips' world file, `.prj` and boundary files.

- 3.3.2 has no tasks: make a zip holding `odm_orthophoto/odm_orthophoto.tif` (copied from a 4.1.1 task with
  `docker cp`), create a project named "Live check export", and import the zip
  (`POST /api/projects/<id>/tasks/import`, a `file`, `--form-string name=...`); a crop set on that task (PATCH the
  task's `crop`) checks 3.3.2's GEOS crop.
- Afterwards: delete that project (`DELETE /api/projects/<id>/`), the import's upload in the stack's
  `/webodm/app/media/tmp` (a `tmp*.upload` of the zip's size and time) and the jobs' `tweakui-export-*` folders there
  (in `tw-worker` / `tw3-worker`; list them before the check: anything older is not the check's), and OUTDIR.
- A failure test that kills nothing (a mutation of `stop()`) leaves its fake tool running in `tw-webapp`: find it by
  its command line under `/proc` and stop it by PID.

## Advanced Map Export on the 2D map (the Export control)

- `node dev/export-lengths-check.js BASE USER PASSWORD OUTDIR TASK [PROJECT]` checks the shapes' lengths: labels and
  boxes, a width typed (the first corner staying), a label clicked, the rotate handle, feet, an L's side, a circle,
  and the dialog's exact size for an unturned rectangle (25 x 15 m: 500 x 300 px at 5 cm/px), then for the turned
  one: the dial following it ("Set by the rectangle.", no turn sent, still 500 x 300), a quarter turn on (300 x 500)
  and off its quarter turns (the larger box, the sentence saying so); dry runs only.
- `node dev/export-map-check.js BASE USER PASSWORD OUTDIR TASK [PROJECT]` drives it at desktop and phone width (a
  finger through CDP touch events) and prints what it saw; look at OUTDIR's screenshots. On 4.1.1: TestRGB's task
  and project 1 (TestThermal and TestRGB overlap there).
- 3.3.2: `python3 dev/export-import.py BASE USER PASSWORD ZIP` makes "Live check export" with two tasks from one
  orthophoto zip (as above). WebODM's project map shows only one of two near-identical tasks, so run the map check
  with `SKIP_PROJECT=1` and `node dev/export-several-check.js BASE USER PASSWORD OUTDIR TASK PROJECT` (the other
  task through Ortho Overlays).
- Open each several-task zip with GDAL (the pinned image, as `export-inspect.py`): every file's geotransform must be
  the same grid.
- Synthetic touch: the first tap after a CDP touch sequence is lost in headless Chromium, also after a plain pan
  (the map check taps the panel's title first). Leaflet keeps a closed popup for its 200 ms fade: a press right after
  closing one lands on it.
- `node dev/export-turn-check.js BASE USER PASSWORD OUTDIR TASK [PROJECT]` checks the dialog's Turn row: the dial
  dragged and a turn typed with a decimal comma (the sentence, the size line's "turned", the preview following), a
  turned PNG with the North Arrow downloaded to OUTDIR (look at it: the arrow top right, pointing to north), KMZ
  greying the dial, the North Arrow remembered and the turn not, and a phone width. It prints the preview answers
  (200s; a 204 means no preview).
- Afterwards, as for the engine: the project, the uploads and the `tweakui-export-*` folders in both workers (and any
  `tweakui-preview-*` left in the web container's temporary folder: there should be none).

## Advanced Map Export's layers (Surface Model, Terrain Model, Plant Health)

- `node dev/export-layers-check.js BASE USER PASSWORD OUTDIR TASK PROJECT` opens the task's map on the Surface Model
  (WebODM's map type button: `?t=dsm` doesn't set it), exports it with the orthophoto in one zip, an area of Plant
  Health as index values, an ASCII Grid from the Dashboard's Surface Model (Advanced), and opens the dialog at phone
  width; it prints the dialog's lines, the dry run's request and any failed request. The task needs a Surface Model
  (TestRGB has one, no Terrain Model). `dev/export-inspect.py` reads every image in the zips, `.asc` and `.xyz` too.
- 3.3.2: a zip holding `odm_orthophoto/odm_orthophoto.tif` and `odm_dem/dsm.tif` (both from the 4.1.1 task) through
  `dev/export-import.py`, as above. Its selector check reports `ortho_export.dsm` missing unless a task there has a
  Surface Model.
- Afterwards, as for the engine.

## Before and afterwards

Note what is there already: the user works on this server too. Give everything the check creates a name of its
own (e.g. starting "Live check"), delete only that afterwards, and say what was checked and what was removed.
