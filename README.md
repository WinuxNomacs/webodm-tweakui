<p align="center"><img src="docs/public/tweakui-logo-med.jpg" alt="TweakUI" width="100%"></p>

# TweakUI for WebODM

A [WebODM](https://github.com/WebODM/WebODM) plugin of small enhancements to WebODM's interface. It works through
WebODM's plugin system only: it changes nothing in WebODM itself and can be turned off at any time in
Administration > Plugins.

**Status: experimental.**

## Features

The full documentation, with a screenshot of each feature, is at **https://winuxnomacs.github.io/webodm-tweakui/**.

Each user has their own TweakUI settings: the **TweakUI** item near the bottom of WebODM's side menu, just above
About, opens them. A change is saved as soon as it is made (a green "Saved" banner confirms it) and takes effect on
the next page you open. Beside each feature in the settings is a screenshot of it; click it to see it full size.
Every feature is off until you turn it on, except the theme menu.

- [**General**](https://winuxnomacs.github.io/webodm-tweakui/general): a units menu in the header, linked to the
  maps' units selector (Units Menu); a tab that narrows the side menu to its icons, then hides it (Collapsible
  Navigation Pane), or keeps it hidden until the pointer reaches the window's edge (Auto-hide), and a divider that resizes it, down to its icons (Resizable Navigation Pane); in the Task Options
  dialog, each group's count of configured options, those not at their default (Configured Option Counts), and
  those options shown under a collapsed group (Configured Options When Collapsed); the Options dropdown replaced by a menu
  with User Presets and System Presets submenus, A-Z (Preset Menu with Filter); on the Dashboard, a task's start
  and end times, preset, options as bubbles, ODX command and current step (Enhanced Task Details), a minimized task's buttons kept in view (Task Buttons When Minimized), and fireworks every
  few seconds, and at the pointer on a right-click unless you turn that off (Surprise Me, Rockets on Right-click).
- [**Themes**](https://winuxnomacs.github.io/webodm-tweakui/themes): your own colours for WebODM, seen only by you: WebODM's theme,
  one of 11 presets (Catppuccin, Solarized, Dracula, Nord, Gruvbox, One Dark), your own themes copied from any theme
  with a live preview (imported and exported as JSON) or themes an administrator publishes to every user; a sample of
  WebODM's controls in the current theme, and a theme menu in the header.
- [**2D Map**](https://winuxnomacs.github.io/webodm-tweakui/map-2d): orthophoto, elevation and plant health exports for CAD
  and GIS, of the whole map or an area drawn on it and sized by its lengths, one task or several together on one pixel grid: smaller, in
  another CRS, turned so another direction is up, by a dial or a turned rectangle at its exact size (with a preview and a north arrow), as a GeoTIFF for CAD, a JPEG or PNG with its world file, or elevations as an ESRI ASCII Grid or XYZ
  points for a Civil 3D surface (Advanced Map Export); panels you can drag
  anywhere within the map (Movable Panels), the project's other tasks' orthophotos over the task's own or side by side with it, with a
  divider to drag, horizontal or vertical, on the side you choose (Ortho Overlays), the task's photos that show a clicked spot (Source Frames), 3 more zoom steps and the wheel's zoom
  sensitivity, also set from a button on the map (Deeper Zoom, Zoom Sensitivity), a search box for an address
  or coordinates (Map Search), and a faster map: tiles kept on the server once drawn and reused by the browser (Tile
  Cache), tiles loaded beyond the view's edges and kept after they leave it (Preload Tile Panning, Keep
  More Tiles), a quicker fade-in (Fade-in Speed), and fewer tile requests while zooming, for a slow connection
  (Fewer Tile Requests).
- [**3D Map**](https://winuxnomacs.github.io/webodm-tweakui/map-3d): Source Frames on the model, and a mouse wheel
  that zooms toward what is under the pointer (Zoom to Pointer), as far a notch as you choose (Zoom Sensitivity).
- [**Storage**](https://winuxnomacs.github.io/webodm-tweakui/storage): how much of your quota each project and task
  uses, each task's files by kind, compacting or deleting them, and backing up and importing tasks as WebODM's own
  backup zips; administrators see every user's.
- [**Performance**](https://winuxnomacs.github.io/webodm-tweakui/performance): each processing node's cores, memory
  and queue, the server's OS and CPU (model, cores and threads, clock), its CPU load (live, as in top), disk space and activity (reads and writes per second for each
  drive) and memory, with graphs over time as the page refreshes (and, for superusers, the server's
  top processes by CPU and memory), recent tasks' processing times, photos placed (and
  those left out, by name, which you can remove from the task), GPU and what their logs warn of (failed tasks too),
  an Actions menu on each (its log, Restart, its report), and a General Assessment of whether the nodes' memory
  suits your tasks by WebODM's hardware requirements.
- [**Administration**](https://winuxnomacs.github.io/webodm-tweakui/administration): one page, Administration >
  TweakUI, where superusers can withhold Storage and Performance from users (both are available by default) and
  publish themes to every user.

## Requirements

WebODM 3.3.2 or later (tested on 3.3.2, 4.0.0, 4.1.0 and 4.1.1, and on 4.0.0's and 4.1.0's native Windows app).

## Installing

In WebODM, Administration > Plugins: install TweakUI from the plugin directory, or upload the latest release's
`tweakui-<version>.zip` from this repository's [releases](https://github.com/WinuxNomacs/webodm-tweakui/releases).

To update, click **Update** beside TweakUI in Administration > Plugins, then restart WebODM. Settings and themes are
kept; Tile Cache's tiles are not ([Updating](https://winuxnomacs.github.io/webodm-tweakui/install#updating)).

## Outside services

None: the plugin calls no outside service. It keeps each user's settings and themes in the plugin's per-user data
store in WebODM's database, and the published themes in its global data store.

## Developing

Pull requests are welcome. To add a tweak of your own, see
[CONTRIBUTING.md](CONTRIBUTING.md) and the documentation's
[Adding a Tweak](https://winuxnomacs.github.io/webodm-tweakui/adding-a-tweak) page. Each setting is declared once
in `tweakui/features.py`, and each tweak is one script in `tweakui/public/` built on the shared helpers of
`core.js`.

See [CLAUDE.md](CLAUDE.md) for the dev environment (`dev/webodm.sh`), tests and the release steps, and the
documentation's [Developing](https://winuxnomacs.github.io/webodm-tweakui/developing) page. The features' screenshots in `tweakui/public/previews/` (the
settings page's previews and the documentation's images) are retaken from a running WebODM with
`TW_USER=... TW_PASSWORD=... npm run screenshots` (`dev/screenshots.js`). The documentation is `docs/`
(VitePress): `npm run docs:dev` to work on it, `npm run docs:build` to build it; `.github/workflows/docs.yml`
publishes it to GitHub Pages on a release tag or by hand.

## Community

Questions, ideas or help with WebODM: [Join the WebODM Community Discord](https://discord.gg/hYDk9f28J6).

## Thanks

TweakUI exists thanks to these projects and the people behind them.

- **[WebODM](https://github.com/WebODM/WebODM)**: [Piero Toffanin](https://github.com/pierotofy), who made WebODM
  possible, and [its contributors](https://github.com/WebODM/WebODM/graphs/contributors). TweakUI is a plugin for it
  and follows its [plugin guide](https://docs.webodm.org/plugin-development-guide).
- **The processing engines** whose tasks TweakUI shows: [ODX](https://github.com/WebODM/ODX), WebODM 4's, and
  [ODM](https://github.com/OpenDroneMap/ODM) by the OpenDroneMap community, WebODM 3's.
- **Included in TweakUI**: [fireworks-js](https://fireworks.js.org/) by Vitalij Ryndin (MIT licence), Surprise
  Me's fireworks, in `tweakui/public/vendor/fireworks-js/` with its [LICENSE](tweakui/public/vendor/fireworks-js/LICENSE);
  and the Ortho Overlays comparison's divider, `split.js` from the
  [DJI Thermal Analyzer](https://github.com/WinuxNomacs/webodm-dji-thermal) plugin (AGPL-3.0), in
  `tweakui/public/vendor/split/`.
- **What TweakUI builds on through WebODM**: [Leaflet](https://leafletjs.com/) (the 2D map) by Volodymyr Agafonkin,
  [Potree](https://potree.org/) (the 3D view) by Markus Schütz, [Bootstrap](https://getbootstrap.com/),
  [Font Awesome](https://fontawesome.com/), [Django](https://www.djangoproject.com/) and
  [Django REST framework](https://www.django-rest-framework.org/) by Tom Christie.
- **The theme presets' palettes**: [Catppuccin](https://catppuccin.com/) (the Catppuccin community),
  [Solarized](https://ethanschoonover.com/solarized/) by Ethan Schoonover, [Dracula](https://draculatheme.com/) by
  Zeno Rocha, [Nord](https://www.nordtheme.com/) by Sven Greb, [Gruvbox](https://github.com/morhetz/gruvbox) by
  Pavel Pertsev and [One Dark](https://github.com/atom/one-dark-syntax) by the Atom team.
- **The tools that build and test it**: [VitePress](https://vitepress.dev/) by Evan You,
  [Jest](https://jestjs.io/), [Playwright](https://playwright.dev/) by Microsoft, [ESLint](https://eslint.org/) by
  Nicholas C. Zakas and [Ruff](https://docs.astral.sh/ruff/) by Charlie Marsh.

## License

AGPL-3.0, see [LICENSE](LICENSE).
