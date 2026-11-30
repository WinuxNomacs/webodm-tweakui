"""
Every TweakUI setting, declared once: its name and default, where it sits on the settings page (a category and a
group), its label and description there (a line and More), its preview screenshot, and the scripts it needs on
WebODM's pages.

From this list come the defaults (settings.DEFAULTS), the settings page's controls (templates/settings.html) and
the scripts the plugin puts on every page (plugin.py). Adding a tweak starts here; the docs' "Adding a Tweak" page
has the rest.
"""
from django.utils.translation import gettext_lazy as _

# On every page before the features' scripts, in this order: the user's settings (a view, api.settings_script), the
# shared helpers, and TweakUI's side-menu items
CORE_SCRIPTS = ["settings.js", "core.js", "main.js"]


class Setting:
    """A setting. A boolean one is a checkbox on the settings page; a number one (number=(minimum, maximum, step), a
    whole-number default) a slider moving in steps with a box beside it that takes any whole number in the range, and
    unit the word after the box; values=(a, b, ...) in place of number: a slider through just those values, in that
    order, and a box that takes only them; one without a label has no control there (its category's template draws it). parts:
    settings shown under this one, greyed out while it is off (a part may have parts of its own). scripts: in
    public/, the ones it needs, in the order they load (a script shared by several settings is loaded once).
    summary: one line under the label saying what you get; more: the rest (how it works, the Windows app, a phone,
    what is remembered), behind the summary's More button. admin_label and admin_help: a superuser may withhold the
    setting from users on Administration > TweakUI (access.py), where these name and describe it. estimate: for a 2D
    map Speed number, which of settings_page.js's memory estimates goes under it ("load_ahead" or "keep_more")."""

    def __init__(self, name, default, label=None, summary=None, more=None, preview=None, scripts=(), parts=(),
                 admin_label=None, admin_help=None, number=None, unit=None, values=None, estimate=None):
        self.name = name
        self.default = default
        self.label = label
        self.summary = summary
        self.more = more
        self.preview = preview
        self.scripts = list(scripts)
        self.parts = list(parts)
        self.admin_label = admin_label
        self.admin_help = admin_help
        self.admin_control = admin_label is not None
        self.values = tuple(values) if values else None
        self.number = (self.values[0], self.values[-1], None) if self.values else (tuple(number) if number else None)
        self.unit = unit
        self.estimate = estimate


class Group:
    """A framed group of settings under a heading"""

    def __init__(self, title, settings):
        self.title = title
        self.settings = list(settings)


class Category:
    """A category of the settings page: a link in its navigation pane and a section. template: a template of its own,
    drawn after its groups (Themes' list of themes, editor and sample)"""

    def __init__(self, id, label, icon, groups=(), settings=(), template=None):
        self.id = id
        self.label = label
        self.icon = icon
        self.groups = list(groups)
        # Settings with no control in a group (the template's)
        self.settings = list(settings)
        self.template = template


CATEGORIES = [
    Category("general", _("General"), "fa fa-cog fa-fw", groups=[
        Group(_("Global Controls"), [
            Setting("units_in_header", False, _("Units Menu"),
                    _("A units menu in the header: Metric, Imperial or Imperial (US)."),
                    more=_("The same choice as the units selector on the 2D and 3D maps, kept in step with it. It sits "
                           "left of the paintbrush, or in the side menu on WebODM's Windows app, which has no header."),
                    preview="units-in-header", scripts=["units_menu.js"]),
        ]),
        Group(_("Navigation Pane"), [
            Setting("hide_nav_pane", False, _("Collapsible Navigation Pane"),
                    _("A tab on the side menu's edge shrinks it to its icons, hides it or brings it back."),
                    more=_("The tab sits on the divider between the side menu and the page, near the top. Each click "
                           "takes the side menu one step: its icons alone (each one's name shows when you point at "
                           "it), then hidden, giving the page the whole width, then back to its usual width. "
                           "Remembered in this browser. Not on a phone, where the side menu is already the header's "
                           "menu button."),
                    preview="hide-navigation-pane", scripts=["nav_pane.js"], parts=[
                        Setting("auto_hide_nav_pane", False, _("Auto-hide"),
                                _("The side menu stays hidden until the pointer nears the window's left edge."),
                                more=_("Then it shows over the page (which keeps its size), and hides again once the "
                                       "pointer leaves it. The tab pins it open, and a second click unpins it."),
                                preview="auto-hide-navigation-pane", parts=[
                                    Setting("auto_hide_delay", 500, _("Hide Delay"),
                                            _("How long the side menu waits after the pointer leaves it before it "
                                              "hides."),
                                            number=(200, 3000, 100), unit=_("ms")),
                                ]),
                    ]),
            Setting("resize_nav_pane", False, _("Resizable Navigation Pane"),
                    _("Drag the side menu's edge to make it wider or narrower."),
                    more=_("The divider between the side menu and the page is the handle, down to the side menu's "
                           "icons alone (each one's name shows when you point at it). A double click on the divider "
                           "puts back the usual width. Remembered in this browser. Not on a phone."),
                    preview="resize-navigation-pane", scripts=["nav_pane.js"]),
        ]),
        Group(_("Task Options"), [
            Setting("show_configured_option_count", False, _("Configured Option Counts"),
                    _("In the Task Options dialog, each group's heading counts its configured options."),
                    more=_("An option is configured when it isn't at its default; the count reads e.g. (1/13)."),
                    preview="show-configured-option-count", scripts=["task_options.js"]),
            Setting("expand_configured_options", False, _("Configured Options When Collapsed"),
                    _("In the Task Options dialog, a collapsed group still shows its configured options."),
                    more=_("Those not at their default, so you can change them there. The Expand/Collapse button "
                           "cycles Expand All, Collapse All and Collapse All but Configured."),
                    preview="expand-configured-options", scripts=["task_options.js"]),
            Setting("replace_preset_menu", False, _("Preset Menu with Filter"),
                    _("A task's Options dropdown becomes a menu of its presets A-Z, with a filter box."),
                    more=_("For a new or edited task: the presets in two submenus, User Presets (your own saved "
                           "presets) and System Presets (WebODM's, Default among them), below (Custom), and a box at "
                           "the top that filters them as you type."),
                    preview="replace-preset-options-menu", scripts=["preset_menu.js"]),
        ]),
        Group(_("Task Details"), [
            Setting("enhanced_task_details", False, _("Enhanced Task Details"),
                    _("Adds the parts turned on below to a task's details on the Dashboard."),
                    preview="enhanced-task-details", scripts=["task_details.js"], parts=[
                        Setting("task_details_times", True, _("Start and End Times"),
                                _("When the task started and finished, after Created on.")),
                        Setting("task_details_preset", True, _("Matching Preset"),
                                _("The preset the task's options match, or Custom.")),
                        Setting("task_details_options", True, _("Option Bubbles"),
                                _("Each option in its own bubble, in place of WebODM's one-line Options.")),
                        Setting("task_details_command", True, _("ODX Command"),
                                _("The command to run the task yourself, with a copy button.")),
                        Setting("task_details_step", True, _("Current Processing Stage"),
                                _("While the task runs, the ODM stage it is in, e.g. Current Step (8/13): Texturing.")),
                    ]),
            Setting("expand_task_controls", False, _("Task Buttons When Minimized"),
                    _("On the Dashboard, a minimized task still shows its buttons (Download, Map, Report…)."),
                    more=_("The +/- beside its name cycles buttons only, expanded and fully minimized."),
                    preview="expand-task-controls", scripts=["task_controls.js"]),
        ]),
        Group(_("Just for Fun"), [
            Setting("surprise_me", False, _("Surprise Me"),
                    _("Fireworks go off over every page every few seconds until you turn this off."),
                    more=_("With Rockets on Right-click, a right-click (Ctrl+click on a Mac) sends one to the pointer "
                           "(Shift + right-click for the browser's menu). They're silent and clicks go through them."),
                    preview="surprise-me", scripts=["surprise_me.js"], parts=[
                        Setting("surprise_me_interaction", True, _("Rockets on Right-click"),
                                _("A right-click (Ctrl+click on a Mac) sends a rocket."),
                                more=_("Turn this off to leave the mouse to the browser and the page: the fireworks "
                                       "still go off.")),
                    ]),
        ]),
    ]),
    Category("themes", _("Themes"), "fa fa-palette fa-fw", groups=[
        Group(_("Theme Menu"), [
            Setting("show_theme_menu", True, _("Theme Menu"),
                    _("A paintbrush in the header to change the theme from any page."),
                    more=_("It sits left of your user icon, or in the side menu on WebODM's Windows app, which has no "
                           "header."),
                    preview="theme-menu", scripts=["theme_menu.js"]),
        ]),
    ], settings=[
        # "webodm" (WebODM's own theme), a preset id of themes.PRESETS, "own:<id>", one of the user's own themes, or
        # "published:<id>", one an administrator published (custom_themes); settings.allowed checks it
        Setting("theme", "webodm"),
    ], template="settings_themes.html"),
    Category("map2d", _("2D Map"), "fa fa-map fa-fw", groups=[
        Group(_("Export"), [
            # ortho_export.js, the Export dialog, and ortho_export_map.js, the 2D map's Export control; export.py and
            # api.ExportView (ExportManyView for several tasks) make the file on WebODM's worker (the API answers only
            # a user who has it on)
            Setting("ortho_export", False, _("Advanced Map Export"),
                    _("Export the orthophoto, Surface Model, Terrain Model or Plant Health, or an area of them, "
                      "smaller, in another CRS, or for CAD and GIS: GeoTIFF, JPEG or PNG with a world file, KMZ, and "
                      "elevations as ASCII Grid or XYZ points."),
                    more=_("Orthophoto (Advanced), Surface Model (Advanced) and Terrain Model (Advanced) items in "
                           "Download Assets (a task's row on the Dashboard, its popup on the 2D map, the 3D view) open "
                           "it, and so does an Export button on the 2D map "
                           "(bottom right), which also draws an area to export (a rectangle, a circle or a polygon) "
                           "and exports the tasks shown on the map together, on one pixel grid. Tick the layers, each "
                           "with its format and colours (as the map shows them); elevations follow the CRS's unit. "
                           "Choose the size as a "
                           "resolution, a percent of full size or the longest side in pixels; the CRS; the format; "
                           "and white or transparent around it. The size and the file's name show before you "
                           "download. WebODM's server makes the file, and the export stops if you close the window. "
                           "Your last choices are remembered in this browser."),
                    preview="ortho-export", scripts=["ortho_export.js", "ortho_export_map.js"]),
        ]),
        Group(_("Controls"), [
            Setting("movable_controls", False, _("Movable Panels"),
                    _("Drag the map's panels (Layers, Base Maps, Measure, Contours…) anywhere within the map."),
                    more=_("A panel is dragged by its title. A panel that closes reopens in its usual place."),
                    preview="movable-controls", scripts=["movable_controls.js"]),
            Setting("other_tasks", False, _("Ortho Overlays"),
                    _("On a task's map, show another task's orthophoto over this one's."),
                    more=_("A button below Layers lists the project's other tasks that have an orthophoto. Check one "
                           "to show it over this task's, with its own opacity slider. Its Side By Side button splits "
                           "the map with a divider you drag: that orthophoto on one side, this task's on the other. "
                           "Choose the side, and turn the divider horizontal or vertical (or right-click it)."),
                    preview="other-tasks", scripts=["vendor/split/split.js", "other_tasks.js"]),
            Setting("source_frames_2d", False, _("Source Frames"),
                    _("Click the map to list the task's photos that show that spot."),
                    more=_("A button beside Share turns it on. A window lists the photos best first, with each "
                           "photo's details, a full-frame view and a download."),
                    preview="source-frames-2d", scripts=["pick3d.js", "source_frames.js"]),
            Setting("zoom_override_2d", False, _("Deeper Zoom"),
                    _("The map zooms in 3 steps further than WebODM lets it."),
                    more=_("Each step twice as close, with the wheel, the + button and a pinch."),
                    preview="zoom-override-2d", scripts=["pick3d.js", "zoom_override.js"], parts=[
                Setting("zoom_sensitivity_2d", 100, _("Zoom Sensitivity"),
                        _("How far a mouse wheel notch zooms the map."),
                        more=_("100% as WebODM does (a whole step, or two in some browsers), 50% half that, 200% "
                               "twice. Away from 100% the map can rest between steps (its tiles slightly scaled). A "
                               "button on the map changes it too, as you zoom."),
                        preview="zoom-sensitivity-2d", number=(10, 200, 10), unit="%"),
            ]),
            Setting("map_search", False, _("Map Search"),
                    _("A search button on the map: go to an address, a place or coordinates."),
                    more=_("The button above the zoom buttons opens a search box. Type an address or place and press "
                           "Enter (OpenStreetMap's Nominatim looks it up), or coordinates such as 46.84, -91.99 or "
                           "46°50'24\"N 91°59'24\"W, and the map goes there."),
                    preview="map-search", scripts=["map_search.js"]),
        ]),
        Group(_("Speed"), [
            # map_tiles.js changes WebODM's orthophoto, DSM and DTM layers (Leaflet 1.3.1's tile layers); with Tile
            # Cache their tiles come from api.CachedTiles (tile_cache.py)
            Setting("tile_cache", False, _("Tile Cache"),
                    _("The map's orthophoto, DSM and DTM tiles are kept once drawn, so they come back at once."),
                    more=_("WebODM draws every tile each time it is asked for, even one you have just seen. With "
                           "this on, TweakUI keeps the tiles it draws for you and serves them again, to you and to "
                           "anyone else with this on. Your browser shows the tiles it has kept without asking the "
                           "server first. A task processed again gets new tiles the next time its map opens. The "
                           "server keeps up to 1 GB of tiles, the least recently used going first."),
                    scripts=["map_tiles.js"], admin_label=_("Tile Cache"),
                    admin_help=_("Users may have the map's tiles kept on the server once drawn (up to 1 GB in all, "
                                 "shared by everyone with it on) and in their browser.")),
            # Each a checkbox (off: WebODM's own) with its number beneath
            Setting("load_ahead_on", False, _("Preload Tile Panning"),
                    _("The map loads tiles beyond the edges of the view, so they are there before you pan to them. "
                      "It helps panning only, not zooming."),
                    more=_("Without it, as in WebODM, only the tiles in view are loaded, so the edges fill in as you "
                           "pan. The tiles in view always load first: those beyond wait until they have, and the map "
                           "is still. More tiles are loaded (up to 9 times as many at 100%, 25 times at 200%), which "
                           "Tile Cache makes cheaper. It loads only the zoom level you are at, so after a zoom the "
                           "new level's tiles still fill in as they arrive. Each uses some of the browser's memory: "
                           "the estimate under "
                           "Distance is for a window of this size."),
                    scripts=["map_tiles.js"], admin_label=_("Preload Tile Panning"),
                    admin_help=_("Users may have the map load tiles beyond the view's edges (up to 25 times the tiles "
                                 "in view, each drawn by the server unless Tile Cache has kept it)."),
                    parts=[
                Setting("load_ahead", 25, _("Distance"),
                        _("How far beyond each edge, as a share of the view's width and height. At most 100% on a "
                          "phone or a device with 4 GB of memory or less."),
                        number=(25, 200, 25), unit="%", estimate="load_ahead"),
            ]),
            Setting("keep_more_tiles_on", False, _("Keep More Tiles"),
                    _("The map keeps more tiles after they leave the view, so panning back shows them at once."),
                    more=_("Without it, as in WebODM, the map keeps 2 rows of tiles beyond those loaded, which on a "
                           "high-resolution screen is only a few hundred pixels. It keeps columns at the sides from "
                           "the view's width and rows above and below from its height. Kept tiles use the browser's "
                           "memory: the estimate under Amount is the most for a window of this size."),
                    scripts=["map_tiles.js"], parts=[
                Setting("keep_more_tiles", 50, _("Amount"),
                        _("How much more it keeps, as a share of the view's width and height. At most 50% on a phone "
                          "or a device with 4 GB of memory or less."),
                        number=(25, 100, 25), unit="%", estimate="keep_more"),
            ]),
            Setting("fade_in_speed_on", False, _("Fade-in Speed"),
                    _("Changes how long a tile takes to fade in once it arrives, on the basemap too."),
                    more=_("Without it, as in WebODM, a tile fades in over 200 ms. Shorter shows each tile sooner, "
                           "longer fades it in more gently; it doesn't load any faster."),
                    scripts=["map_tiles.js"], parts=[
                Setting("fade_in_speed", 0, _("Duration"),
                        _("How long a tile takes to fade in: 0 shows it at once, 200 ms is WebODM's own."),
                        values=(0, 50, 100, 200, 300, 400), unit=_("ms")),
            ]),
            Setting("fewer_tile_requests", False, _("Fewer Tile Requests"),
                    _("While zooming, the map waits for the zoom to end before asking for tiles. Can help on a slow "
                      "or unreliable connection to the server."),
                    more=_("Without it, a pinch, the wheel or the map flying to a place asks for the tiles of each "
                           "zoom level it passes. Fewer tiles to draw makes the map quicker to settle, above all on "
                           "a phone or a high-resolution screen, and fewer requests leave more of a slow connection "
                           "for the tiles you stop at."),
                    scripts=["map_tiles.js"]),
        ]),
    ]),
    Category("map3d", _("3D Map"), "fa fa-cube fa-fw", groups=[
        Group(_("Controls"), [
            Setting("source_frames_3d", False, _("Source Frames"),
                    _("Click the model to list the task's photos that show that spot."),
                    more=_("A button beside Share turns it on. A window lists the photos best first, with each "
                           "photo's details, a full-frame view and a download."),
                    preview="source-frames-3d", scripts=["pick3d.js", "source_frames.js"]),
            Setting("zoom_override_3d", False, _("Zoom to Pointer"),
                    _("The mouse wheel zooms toward what is under the pointer, not the middle of the view."),
                    more=_("So you can get close to any surface (the points or the model), and a trackpad's "
                           "two-finger scroll zooms at a gentle pace. Over empty space it zooms as before."),
                    preview="zoom-override-3d", scripts=["pick3d.js", "zoom_override.js"], parts=[
                Setting("zoom_sensitivity_3d", 100, _("Zoom Sensitivity"),
                        _("How far a mouse wheel notch zooms toward what is under the pointer."),
                        more=_("100% is a tenth of the way, 50% half that, 200% twice. A button in the 3D view "
                               "changes it too, as you zoom."),
                        preview="zoom-sensitivity-3d", number=(10, 200, 10), unit="%"),
            ]),
        ]),
    ]),
    Category("diagnostic", _("Diagnostic"), "fa fa-chart-pie fa-fw", groups=[
        Group(_("Storage View"), [
            # main.js adds the side-menu item; the page is the plugin's own (storage.html)
            Setting("storage_view", False, _("Storage View"),
                    _("A Storage page: how much of your quota each project and task uses."),
                    more=_("Under Diagnostic in the side menu (under TweakUI when the Diagnostic plugin is off). It "
                           "also shows each task's files by kind, and lets you compact tasks (delete their photos, "
                           "keep their results) or delete tasks and projects, back up completed tasks as WebODM's "
                           "backup zips and import zips into a project."),
                    preview="storage", admin_label=_("Storage View"),
                    admin_help=_("Users may turn on the Storage page: their projects' and tasks' sizes, compact, delete, "
                                 "back up and import tasks.")),
        ]),
        Group(_("Performance View"), [
            # main.js adds the side-menu item; the page is the plugin's own (performance.html)
            Setting("performance_view", False, _("Performance View"),
                    _("A Performance page: the processing nodes, the server's load and your recent tasks."),
                    more=_("Under Diagnostic in the side menu (under TweakUI when the Diagnostic plugin is off). It "
                           "shows each processing node's cores, memory and queue, the server's CPU load, disk space "
                           "and activity and memory, your recent tasks (failed ones too) with their processing times "
                           "and what their logs warn of (with a button to remove the photos a task left out) and a "
                           "menu each (its log, Restart, its report), and whether the nodes have enough memory for "
                           "your tasks, by WebODM's hardware requirements. Superusers also get Processes: the "
                           "server's top processes by CPU and memory."),
                    preview="performance", admin_label=_("Performance View"),
                    admin_help=_("Users may turn on the Performance page: the processing nodes they may use, the "
                                 "server's CPU load, disk and memory, and their recent tasks with what their logs "
                                 "warn of; they can remove photos left out from their own tasks and restart them."),
                    parts=[
                        Setting("performance_refresh", 3, _("Refresh Every"),
                                _("How often the Performance page refreshes its CPU load, disk activity and memory."),
                                more=_("While the page is open. The free disk space is refreshed every 10 seconds."),
                                number=(1, 10, 1), unit=_("s")),
                        Setting("performance_history", 5, _("History Length"),
                                _("How much time the Performance page's graphs show, from when the page was opened."),
                                number=(1, 30, 1), unit=_("min")),
                    ]),
        ]),
    ]),
]


def all_settings():
    """Every setting, in the settings page's order (each one's parts after it)"""
    for category in CATEGORIES:
        for group in category.groups:
            for setting in group.settings:
                yield from _with_parts(setting)
        yield from category.settings


def _with_parts(setting):
    yield setting
    for part in setting.parts:
        yield from _with_parts(part)


def setting(name):
    """The setting of that name"""
    return next(s for s in all_settings() if s.name == name)


def number_control(name, value):
    """A number setting's control off the settings page (its slider, box and default), with the user's value"""
    s = setting(name)
    return {"value": value, "min": s.number[0], "max": s.number[1], "step": s.number[2], "unit": s.unit,
            "default": with_unit(s.default, s.unit)}


def defaults():
    """{name: default} of every setting"""
    return {s.name: s.default for s in all_settings()}


def scripts():
    """The scripts on every page: the core ones, then each setting's, in the settings page's order, each once"""
    names = list(CORE_SCRIPTS)
    for setting in all_settings():
        for name in setting.scripts:
            if name not in names:
                names.append(name)
    return names


def with_unit(value, unit):
    """A number with its unit as the settings show it, such as 100% or 500 ms"""
    if not unit:
        return str(value)
    return "%s%s" % (value, unit) if str(unit) == "%" else "%s %s" % (value, unit)


def page(values, withheld=()):
    """The settings page's categories, each setting with the user's value (values: settings.load) and, for a number
    setting, its default; a withheld one (access.withheld) is greyed"""
    def control(setting):
        return {"name": setting.name, "label": setting.label, "summary": setting.summary, "more": setting.more,
                "preview": setting.preview,
                "value": values.get(setting.name, setting.default), "withheld": setting.name in withheld,
                "number": ({"min": setting.number[0], "max": setting.number[1], "step": setting.number[2],
                            "values": ",".join(str(v) for v in setting.values) if setting.values else None,
                            "last": len(setting.values) - 1 if setting.values else None,
                            "index": (setting.values.index(values.get(setting.name, setting.default))
                                      if setting.values and values.get(setting.name, setting.default) in setting.values
                                      else 0)}
                           if setting.number else None),
                "default": with_unit(setting.default, setting.unit) if setting.number else None,
                "unit": setting.unit, "estimate": setting.estimate, "parts": [control(p) for p in setting.parts]}

    return [{"id": c.id, "label": c.label, "icon": c.icon, "template": c.template,
             "groups": [{"title": g.title, "settings": [control(s) for s in g.settings if s.label]} for g in c.groups]}
            for c in CATEGORIES]
