# 2D Map

## Export > Advanced Orthophoto Export

Off by default.

![The Export dialog over the Dashboard, with the size, CRS, format and background chosen and the file's size and name shown](../tweakui/public/previews/ortho-export.webp)

Export a task's orthophoto smaller than full size, in another coordinate system, or in a format CAD and GIS
programs read directly. An **Orthophoto (Advanced)** item, right after Orthophoto in WebODM's Download menu, opens
the Export dialog. The menu is in three places: a task's row on the Dashboard (Download), a task's popup on the 2D
map (click the orthophoto, then the download button), and the 3D view (the download button at the bottom).

- **Size**, three ways:
  - **Resolution**: how much ground one pixel covers, in the coordinate system's units (cm/px or m/px for metres,
    ft/px for feet). **Full**, **2x**, **4x**, **8x** and **16x** fill it in: 4x is a quarter of the width and
    height, a sixteenth of the pixels.
  - **Percent** of full size: 100% is full size.
  - **Longest Side** in pixels, for a drawing sheet or a screen.
- **CRS**: the task's own, Lat/Lon (EPSG:4326), Web Mercator (EPSG:3857), or any EPSG code you type, such as a US
  State Plane zone in feet for a Civil 3D drawing. The resolution follows the CRS's units.
- **Format**:
  - **GeoTIFF (Raw)**: every band at its original values (multispectral, thermal, the alpha band), for GIS
    programs such as QGIS, ArcGIS or Global Mapper.
  - **GeoTIFF (CAD)**: red, green and blue in a plain TIFF that AutoCAD Map 3D and Civil 3D can place from its
    georeferencing: no BigTIFF (so at most 4 GB), DEFLATE compression, stored in strips.
  - **JPEG + World File** and **PNG + World File**: a zip with the image, its world file (`.jgw` or `.pgw`) and a
    `.prj` with the coordinate system, and GDAL's `.aux.xml`, from which QGIS reads the coordinate system. A
    program that reads world files places the image without the rest. JPEG is at most 65,000 px a side.
  - **KMZ**: for Google Earth, always in latitude and longitude whatever the CRS.
- **Background**: white or transparent around the orthophoto, for GeoTIFF (CAD), PNG and KMZ (JPEG is always
  white, GeoTIFF (Raw) keeps the orthophoto's own alpha band).

Below the choices, the dialog shows the size in pixels, about how large it is before compression, and the file's
name (with the resolution in it, such as `TestRGB-orthophoto-4cm.tif`). When an export can't be made, it says why
there instead (too large for JPEG, finer than the orthophoto's own resolution), and Download waits until it can.

An orthophoto without red, green and blue bands (multispectral, thermal) can only be exported as GeoTIFF (Raw). A
task cropped in WebODM is exported cut to its crop.

**Download** has WebODM's server make the file (the dialog shows its progress), then downloads it as WebODM's own
export does. When nothing would change (full size, the task's CRS, GeoTIFF (Raw), no crop), you get the task's
orthophoto itself at once. Closing the dialog during an export asks first, and **Stop** cancels it on the server;
leaving the page cancels it too. Your last choices are remembered in this browser for next time.

Smaller exports are quick: the server reads the orthophoto's lower-resolution copies, which WebODM keeps inside it.
Downscaling averages pixels; full size keeps them as they are, on the orthophoto's own pixel grid, so exports of the
same task line up.

### On the 2D map: an area, or several tasks

![The 2D map with a rectangle drawn on the orthophoto, its handles at the corners and the middle, and the Export panel open above the Export button](../tweakui/public/previews/ortho-export-map.webp)

An **Export** button joins the map's buttons at the bottom right (beside Share). It opens a panel:

- **Whole Orthophoto** opens the Export dialog for the whole orthophoto.
- **Rectangle**: press and drag. **Circle**: press at the centre and drag out to the radius. **Polygon**: click (or
  tap) each corner, then click the first corner, double-click, press Enter or **Finish** to close it. Backspace
  takes the last corner back. Esc, or the tool's button again, cancels. While you draw, a drag draws instead of
  moving the map (on a phone too), and a click doesn't open the orthophoto's popup.
- Once drawn, the panel shows the shape and its area (m² or hectares, or ft² or acres, following the map's unit
  system). Drag a corner (a circle's edge) to reshape it, or the middle to move it. **Export Area** opens the dialog
  for it, cut to the shape. **Clear** removes it, and so does a new shape, closing the panel, or leaving the page.

A dialog opened from the map lists the **Tasks** whose orthophoto is on the map: on a project's map, the tasks
WebODM shows; on a task's map, that task and the ones ticked in [Ortho Overlays](#controls-ortho-overlays). The
top one under the area is ticked. A task the area misses is greyed out. Tick several to export them together: one
zip, with each task's file named after its task. All the files are in one coordinate system and on one pixel grid
(the first ticked task's), so they overlay pixel for pixel, in CAD too. The dialog shows each task's size; a task
the area turns out to miss is left out, and listed in the zip's `not-exported.txt`.

An area's zip also holds the shape as `boundary.dxf` and `boundary.geojson`, to draw it in CAD or GIS.

<div id="controls-movable-controls"></div>

## Controls > Movable Panels

Off by default.

![A map panel dragged away from its usual place](../tweakui/public/previews/movable-controls.webp)

Drag the map's panels (Layers, Base Maps, Measure, Contours, Object Detection, Ortho Overlays) by their title, with
the mouse or a finger, anywhere within the map. A panel that closes reopens in its usual place.

<div id="controls-compare-orthophotos-from-other-tasks"></div>

## Controls > Ortho Overlays

Off by default.

![The Ortho Overlays panel, with another task's orthophoto side by side with the task's own](../tweakui/public/previews/other-tasks.webp)

On a task's map, a button below Layers opens an **Ortho Overlays** panel listing the project's other tasks that have
an orthophoto. Check one to show its orthophoto over the task's own (cropped as in its own task), and set its opacity
with the slider beside it, e.g. to compare before and after. An orthophoto that can't be loaded unticks, and a line
beneath its row says why until the next try. None is shown when the map opens, and nothing is
remembered. A project's own map (Dashboard > the project's **View Map**) already lists every task's layers, so it
has no such button.

Each row's **Side By Side** button, the one WebODM's Layers panel has beside each orthophoto, splits the map with a
divider: that task's orthophoto on one side of the bar, the task's own on the other. Drag the bar's round handle (with
the mouse or a finger) to swipe between them. While a task is compared, a line beneath its row has two buttons:

- **Right** (or **Left**, **Below**, **Above**): the side its orthophoto is on; click it for the other side.
- The **turn** button (its icon the bar's grip lines) turns the divider horizontal or vertical, as a right-click on
  the handle does.

The side and the direction are kept for the next comparison until the page is left. The other ticked tasks'
orthophotos are hidden meanwhile, and a task not ticked is shown just for the comparison. Click Side By Side again
(its arrow) or untick the task to end it, and everything is as it was. One divider is shown at a time: another row's
button, Side By Side in WebODM's Layers panel, or the Thermal Inspector's Swipe (DJI Thermal Analyzer plugin) takes
over, and starting a comparison here turns theirs off.

## Controls > Source Frames

Off by default.

![The Source Frames window listing the photos that show a spot on the map](../tweakui/public/previews/source-frames-2d.webp)

A button beside **Share** (bottom right of the map) finds the task's photos that show a spot. Click it and the label
"Click Map to View Source Frame" shows at the top of the map while Source Frames is on. Each click on the map (a drag
still pans) moves the spot there. The first click opens a window, and each later one updates it: the photos best
first (those where the spot is nearest the middle of the frame), with the best one selected. To look over an area,
click around it.

The selected photo is shown with the spot marked on it, with its file name, capture time, camera, size and the
camera's altitude, a **Download** button, and **Open Full Frame**: the photo full screen, with zoom (wheel, pinch,
buttons, double click), pan, the previous and next photos (arrow keys), and Esc to close. It takes the keyboard focus
(on its Close button) and, closed, gives it back to Open Full Frame, of the photo you ended on. Clicking the button again,
Esc, or the window's × turns Source Frames off. A project's map searches each of its tasks with cameras.

How it finds the photos: from each photo's position, direction and lens (the task's camera shots, as WebODM shows
them in its Cameras layer) and the ground's height (the task's DSM; without one, the point cloud's mean height). A
spot counts as shown when it falls inside the photo's frame, even if something (a roof, a tree) hides it in the
photo. Only tasks with camera shots have the button.

<div id="controls-zoom-override"></div>

## Controls > Deeper Zoom

Off by default.

![The map at WebODM's closest zoom and 3 steps closer](../tweakui/public/previews/zoom-override-2d.webp)

The map zooms in 3 steps further than WebODM lets it (zoom 27 instead of 24, each step twice as close), with the
wheel, the + button and a pinch. Past the orthophoto's own detail, its pixels are enlarged.

### Zoom Sensitivity

A part of Deeper Zoom, at 100% unless you change it. Its label says "(Default: 100%)", on the settings page
and in the panel on the map, as a reminder that 100% is WebODM's own.

![The Zoom Sensitivity panel open beside its button at the bottom left of the map](../tweakui/public/previews/zoom-sensitivity-2d.webp)

How far a mouse wheel notch zooms the map, from 10% to 200%: at 100% a notch zooms as in WebODM (one zoom step, or
two in Chrome on Linux and macOS, where WebODM's map counts a notch as more), at 50% half that, at 200% twice. A
trackpad's two-finger scroll and pinch follow it too, in shares of a notch. Away from 100% the map can rest between
steps, its tiles slightly scaled; the + and - buttons still zoom a whole step.

It is on the settings page (a slider in steps of 10 with a box for any whole number from 10 to 200), and on the map
itself: the gauge button at the bottom left, with the zoom buttons, opens the same slider and box. The map follows
them at once, so you can try a value while zooming, and it is saved when you let go of the slider or leave the box.
Escape or a click elsewhere closes it.

<div id="controls-add-search-button"></div>

## Controls > Map Search

Off by default.

![The search box above the zoom buttons, with coordinates typed in and the map marking them](../tweakui/public/previews/map-search.webp)

A magnifier button above the zoom buttons (bottom left of the map) opens a search box. Type in it and press Enter
(or click its magnifier); the map flies there and marks the place with a yellow ring. Close the box with its × or
Esc, which also takes the ring away. It works on a task's map and a project's map alike.

- **Coordinates** go straight there, at close zoom, with no request to any service. Latitude comes first, unless
  letters say otherwise. These all mean the same place:
  - `46.84, -91.99` or `46.84 -91.99` (decimal degrees, south and west negative)
  - `46.84 N, 91.99 W` or `N46.84 W91.99`
  - `46°50'24"N 91°59'24"W` or `46 50 24 N 91 59 24 W` (degrees, minutes and seconds)
  - `46°50.4'N 91°59.4'W` (degrees and decimal minutes)
- **Anything else** (an address, a town, a landmark) is looked up with
  [OpenStreetMap's Nominatim](https://nominatim.org/), the service WebODM already asks for a photo's place name. Up
  to five results are listed, and the map goes to the first; click another to go there instead. The map fits a
  result's area (a town, a park) or, for a single point, zooms close.

What is sent: only the text of an address search, from your browser to `nominatim.openstreetmap.org`, when you
press Enter, never as you type, and at most once a second, as
[Nominatim's usage policy](https://operations.osmfoundation.org/policies/nominatim/) asks. A search repeated in the
same visit is answered from memory. A server with no internet access can still go to coordinates.

## Speed > Tile Cache

Off by default.

WebODM draws the map's orthophoto, DSM and DTM tiles from the task's files each time they are asked for. That
includes a tile you saw a moment ago, after a reload, or one another user has just looked at. With Tile Cache on,
your map asks TweakUI for its tiles instead. TweakUI has WebODM draw each tile once, keeps it on the server, and
serves it again from there. Measured on a dev server, a kept tile comes back in about 16 ms, where drawing it takes
about 60 ms when the server is idle and several hundred ms under load.

- **Your browser keeps its own copy** and shows it without asking the server. When the map opens, it asks the
  server once per task for a version of the task's tiles, and puts it in each tile's address; the browser shows the
  tiles it has kept for that version at once. A task processed again has a new version, so its tiles are fetched
  anew the next time its map opens (a map already open shows the old ones until you reload it). Tiles asked for
  without a version (before it has come) are checked with the server each time, a short "not modified" answer.
- **A tile is kept per look:** the task, the layer (orthophoto, DSM, DTM, plant health), its colour map, hillshade
  and range, the crop, and whether your browser takes WebP images. Changing any of these on the map gives new tiles,
  and going back gives the kept ones. When a task is processed again, its files change and its tiles are drawn anew.
- **Other plugins' layers are left as they are.** Only the tile images the map makes itself come through Tile
  Cache. A plugin that draws a layer its own way, such as DJI Thermal's Thermal Inspector, still gets WebODM's
  tile addresses and draws as it would without Tile Cache.
- **Who may see a tile** is WebODM's rule as always: it's checked on every request, kept tile or not. A public
  task's tiles are anyone's.
- **The tiles are shared** by everyone with Tile Cache on. The server keeps up to 1 GB of them, in WebODM's media
  folder (`plugins/tweakui/tile-cache`). Past that, the tiles used least recently go first, and so do the tiles of
  deleted tasks.
- An administrator can withhold it from users on
  [Administration > TweakUI](administration#available-to-users).

The first look at a part of the map is no faster: WebODM still draws each tile once.

## Speed > Preload Tile Panning, Keep More Tiles and Fade-in Speed

Three checkboxes for how the map's orthophoto, DSM and DTM layers load and show their tiles (Fade-in Speed the basemap's too), each with a slider
beneath it. Off, each is WebODM's own behaviour; the slider, greyed out until you tick it, says how far it goes. They
work with or without Tile Cache, which makes the extra tiles cheaper for the server.

- **Preload Tile Panning**, with **Distance** (25% to 200%, in steps of 25%; 25% when first ticked). WebODM loads only the
  tiles in view, so when you pan, the edges fill in as they come into view. Preload Tile Panning also loads the tiles within
  that share of the view's width and height beyond each edge, so they are there before you pan to them. At 50%,
  opening a task's map on a dev server loaded 51 tiles instead of 29. At 100% it loads up to 9 times as many as
  WebODM, and at 200% up to 25 times. The tiles in view always come first: those beyond are asked for only once every tile in view has loaded
  and the map is still, and when you pan or zoom, those still loading are cancelled. So the extra tiles never hold
  up the ones you are looking at. They come in rings a quarter of the view wide, nearest first, each once the one
  before has loaded, so only a few wait at any time and the server isn't kept busy with far tiles when you move. That
  matters most for a layer whose tiles are slow to draw, such as DJI Thermal's thermal layer. It helps panning
  only: it loads the zoom level you are at, so after you zoom, the new level's tiles still fill in as they arrive.
  An administrator can withhold it from users on [Administration > TweakUI](administration#available-to-users),
  since without Tile Cache the server draws every extra tile.
- **Keep More Tiles**, with **Amount** (25% to 100%, in steps of 25%; 50% when first ticked). WebODM keeps 2 rows of
  tiles beyond what it has loaded, on every side, and drops the rest as they leave. On a high-resolution screen,
  where WebODM uses tiles half the size, that is only a few hundred pixels, so panning back shows blank tiles while
  they load again. Keep More Tiles adds columns at the sides to cover that share of the view's width, and rows above
  and below to cover that share of its height: on a 1400 × 900 px view with 512 px tiles, 100% keeps 5 columns and 4
  rows. Kept tiles use your browser's memory, and it keeps no more than it needs: a wide view keeps fewer rows than
  columns. It asks the server for nothing more; only the tiles you have already loaded are kept.
- **Fade-in Speed**, with **Duration** (0, 50, 100, 200, 300 or 400 ms; 0 when first ticked). How long a tile takes
  to fade in once it arrives. 200 ms is WebODM's own; 0 shows each tile the moment it arrives, and 300 or 400 fade it
  in more gently. It doesn't load anything faster or slower, only changes how soon a tile appears. It applies to
  the basemap too (the map under the task's layers, chosen with the map's Base Maps button, a Custom one included),
  so the whole map fades alike; the other two leave the basemap as WebODM has it.

On a phone or a small tablet (the screen's shorter side under 768 px, turned sideways or not) or a device whose
browser reports 4 GB of memory or less (Chrome and Edge report it; Firefox and Safari don't), Preload Tile Panning
goes at most 100% and Keep More Tiles at most 50%. Your settings are yours on every device you use, so 200% chosen on
a desktop would otherwise load as much on your phone; the settings themselves stay as you chose them.

Under Distance and Amount, the settings page estimates the browser memory the extra tiles take for each layer shown,
for a map the size of your browser window on your screen, and updates it as you move the slider or resize the window:
"Approximately 65 MB more memory per layer" for Preload Tile Panning's loaded tiles, and "at most" for Keep More Tiles, which
keeps tiles only where you have panned (and keeps more around Preload Tile Panning's while it is ticked). On a small
device, the estimate is for the cap, and says "At most 100% on this device".
Browsers keep tiles off screen compressed, so a tile takes about 0.35 MB (measured in Chromium with 512 px tiles),
not the 1 MB of a full image; the real figure depends on the browser and on what the tiles show.

## Speed > Fewer Tile Requests

Off by default.

While zooming (a pinch, the wheel, or the map flying to a place), the map's orthophoto, DSM and DTM layers ask for
tiles once the zoom ends, not for each zoom level they pass on the way. The server draws fewer tiles, which helps
most on a phone or a high-resolution screen, where every view needs about three times as many.

It can also help on a slow or unreliable connection to the server: the tiles of the levels a zoom passes through are
never asked for, so the connection carries only the tiles of the view you stop at.
