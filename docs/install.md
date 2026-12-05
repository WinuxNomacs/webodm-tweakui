# Install

## Requirements

WebODM 3.3.2 or later (tested on 3.3.2, 4.0.0, 4.1.0 and 4.1.1).

## Installing

In WebODM, Administration > Plugins: install TweakUI from the plugin directory, or upload the latest release's
`tweakui-<version>.zip` from the repository's [releases](https://github.com/WinuxNomacs/webodm-tweakui/releases).

Then each user opens the **TweakUI** item near the bottom of the side menu, just above About, and turns on the
features they want. An administrator can turn the whole plugin off at any time in Administration > Plugins.

## Updating

When a new version is in the plugin directory, Administration > Plugins shows **Update** beside TweakUI. Click it,
then restart WebODM, which the page asks for: until then the old version keeps running. Users' settings and themes,
and the published themes, are kept. [Tile Cache](map-2d#speed-tile-cache)'s tiles are not: they are kept in the
plugin's folder, which an update replaces, so the map draws them again as it is viewed.

## Outside services

None: the plugin calls no outside service. It keeps each user's settings and themes in the plugin's per-user data
store in WebODM's database, and the published themes in its global data store.
