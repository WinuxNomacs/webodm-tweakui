// 2D Map > Advanced Map Export: an "Orthophoto (Advanced)" entry in WebODM's Download Assets menu (a task's
// row on the Dashboard, a task's popup on the 2D map, the 3D model view), after its Orthophoto item, opens TweakUI's
// Export dialog: the orthophoto at a chosen size (a resolution, a percent of full size or its longest side), CRS,
// format and background, made by the plugin's API (export.py) as a job on WebODM's worker and downloaded through
// WebODM's /api/workers/, as WebODM's own export is. The dialog is WebODM's (a Bootstrap modal through jQuery, its
// FormDialog's markup), so it looks like WebODM's in every theme. The last choices are remembered in this browser.
// Closing the dialog during an export asks first; leaving the page cancels it. UMD, so Jest can load it.
(function (root, factory) {
    var node = typeof module === "object" && module.exports;
    var api = factory(node ? require("./core") : root.TweakUI);
    if (node) module.exports = api;
    else if (root.document) {
        // The dialog, for the 2D map's Export control (ortho_export_map.js, loaded next)
        root.TweakUI.orthoExport = api;
        root.TweakUI.feature(root, "ortho_export", api.start, {ready: true});
    }
})(typeof window !== "undefined" ? window : this, function (ui) {
    "use strict";

    // The WebODM elements it relies on, to check against a new WebODM: the Download Assets menu's list
    // (AssetDownloadButtons.jsx) and its Orthophoto item, whose link names the project and task (its Surface Model
    // and Terrain Model items, a task with them has)
    var SELECTORS = {menu: ".asset-download-buttons .dropdown-menu", orthophoto: 'a[href$="/download/orthophoto.tif"]',
        dsm: 'a[href$="/download/dsm.tif"]'};
    // The menu items each entry follows (the Terrain Model's isn't in SELECTORS: many tasks have none)
    var ITEMS = {orthophoto: SELECTORS.orthophoto, dsm: SELECTORS.dsm, dtm: 'a[href$="/download/dtm.tif"]'};
    var NAME = "ortho_export";
    var el = ui.el;

    var LABEL = "Orthophoto (Advanced)";
    var ENTRY = "tweakui-ortho-export-entry";
    var STORE = "tweakui-ortho-export";
    // How often a job is checked, how many failed checks in a row end the wait, the dry run's pause after a change
    var POLL = 2000, RETRIES = 10, DRY_DELAY = 300;
    // The dial: degrees turned for each degree the pointer goes round it; the middle ignored, as a share of its width
    var DIAL_GAIN = 0.9, DIAL_DEAD = 0.12;
    var PRESETS = [1, 2, 4, 8, 16];
    var IDS = /\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/download\/(?:orthophoto|dsm|dtm)\.tif$/;
    // Each entry: after which item, its label, the layer the dialog starts with ticked
    var ENTRIES = [{layer: "orthophoto", label: LABEL}, {layer: "dsm", label: "Surface Model (Advanced)"},
        {layer: "dtm", label: "Terrain Model (Advanced)"}];

    var FORMATS = [
        {id: "gtiff-raw", label: "GeoTIFF (Raw)", hint: "Every band at its original values, for GIS (QGIS, ArcGIS, Global Mapper)."},
        {id: "gtiff-cad", label: "GeoTIFF (CAD)", hint: "Red, green and blue in a plain TIFF (no BigTIFF, up to 4 GB), for AutoCAD Map 3D and Civil 3D."},
        {id: "jpg", label: "JPEG + World File", hint: "A zip: the JPEG, its world file (.jgw) and .prj, for CAD and GIS."},
        {id: "png", label: "PNG + World File", hint: "A zip: the PNG, its world file (.pgw) and .prj, for CAD and GIS."},
        {id: "kmz", label: "KMZ", hint: "For Google Earth. Always in latitude and longitude, whatever the CRS."}
    ];
    var BACKGROUND_FORMATS = ["gtiff-cad", "png", "kmz"];
    // The other layers' formats: an elevation model's values (GeoTIFF, ASCII Grid, XYZ points) or painted with its
    // colour map and hillshade; Plant Health's index values or painted
    var PAINTED = ["gtiff-cad", "jpg", "png", "kmz"];
    var ELEVATION_FORMATS = [
        {id: "gtiff-raw", label: "GeoTIFF (Elevation)", hint: "The elevations (Float32), for GIS and for a Civil 3D surface."},
        {id: "asc", label: "ESRI ASCII Grid", hint: "A zip: the .asc grid and its .prj, which Civil 3D and most CAD and GIS read as a surface."},
        {id: "xyz", label: "XYZ Points", hint: "A zip: a text file with an \"x y z\" line for each pixel with an elevation, and its .prj. Large."},
        {id: "gtiff-cad", label: "GeoTIFF (CAD)", hint: "Painted with the colour map and hillshade, in a plain TIFF for CAD."},
        {id: "jpg", label: "JPEG + World File", hint: "Painted with the colour map and hillshade; a zip with its world file (.jgw) and .prj."},
        {id: "png", label: "PNG + World File", hint: "Painted with the colour map and hillshade; a zip with its world file (.pgw) and .prj."},
        {id: "kmz", label: "KMZ", hint: "Painted with the colour map and hillshade, for Google Earth."}
    ];
    var PLANT_FORMATS = [
        {id: "gtiff-raw", label: "GeoTIFF (Index)", hint: "The formula's values (Float32), for GIS."},
        {id: "gtiff-cad", label: "GeoTIFF (CAD)", hint: "Painted with the colour map, in a plain TIFF for CAD."},
        {id: "jpg", label: "JPEG + World File", hint: "Painted with the colour map; a zip with its world file (.jgw) and .prj."},
        {id: "png", label: "PNG + World File", hint: "Painted with the colour map; a zip with its world file (.pgw) and .prj."},
        {id: "kmz", label: "KMZ", hint: "Painted with the colour map, for Google Earth."}
    ];
    var HILLSHADES = [{id: 0, label: "No Hillshade"}, {id: 6, label: "Normal Hillshade"}, {id: 18, label: "Extruded Hillshade"}];
    var LAYER_ORDER = ["orthophoto", "dsm", "dtm", "plant"];
    var LAYER_NAMES = {orthophoto: "Orthophoto", dsm: "Surface Model", dtm: "Terrain Model", plant: "Plant Health"};
    var Z_UNITS = {m: "metres", ft: "feet", ftUS: "US survey feet"};
    // The ground size's unit, for a CRS's unit
    var GROUND_UNITS = {m: "m", ft: "ft", ftUS: "US ft"};
    var MODES = [{id: "resolution", label: "Resolution"}, {id: "percent", label: "Percent"},
        {id: "longest", label: "Longest Side"}];
    var CRS_CHOICES = [{id: "task", label: ""}, {id: "4326", label: "Lat/Lon (EPSG:4326)"},
        {id: "3857", label: "Web Mercator (EPSG:3857)"}, {id: "custom", label: "Custom EPSG"}];
    var DEFAULTS = {mode: "resolution", value: "", preset: 4, crs: "task", epsg: "", format: "gtiff-cad",
        background: "white", layer_formats: {}, north_arrow: false};
    // The formats that can't be turned and how the server's refusal names them (export.py's UNTURNED); a turn's
    // refusal in latitude and longitude
    var UNTURNED = {asc: "An ASCII Grid", xyz: "XYZ points", kmz: "A KMZ"};
    var DEGREES_REFUSAL = "A map in latitude and longitude can't be turned: choose a CRS in metres or feet";
    // The formats the north arrow is drawn in (export.py's ARROW_FORMATS)
    var ARROW_FORMATS = ["gtiff-cad", "jpg", "png"];
    var SVG = "http://www.w3.org/2000/svg";

    // The menu

    // {project, task} from the Orthophoto item's link, or null
    function idsOf(href) {
        var m = IDS.exec(href || "");
        return m ? {project: decodeURIComponent(m[1]), task: decodeURIComponent(m[2])} : null;
    }

    // Adds the entries after each Orthophoto, Surface Model and Terrain Model item that hasn't one; open(ids, layer)
    // on a click
    function addEntries(doc, open) {
        var menus = doc.querySelectorAll(SELECTORS.menu);
        for (var i = 0; i < menus.length; i++) {
            for (var j = 0; j < ENTRIES.length; j++) {
                var entry = ENTRIES[j];
                var link = menus[i].querySelector(ITEMS[entry.layer]);
                var ids = link && idsOf(link.getAttribute("href"));
                if (!ids || menus[i].querySelector("." + ENTRY + '[data-layer="' + entry.layer + '"]')) continue;
                var li = el(doc, "li", ENTRY), a = el(doc, "a");
                li.setAttribute("data-layer", entry.layer);
                a.href = "#";
                var icon = link.querySelector("i");
                a.appendChild(el(doc, "i", icon ? icon.className : "far fa-image fa-fw"));
                a.appendChild(doc.createTextNode(" " + entry.label));
                a.addEventListener("click", ui.guard(NAME, (function (taskIds, layer) {
                    return function (e) {
                        e.preventDefault();
                        open(taskIds, layer);
                    };
                })(ids, entry.layer)));
                li.appendChild(a);
                var item = link.closest("li") || link.parentNode;
                item.parentNode.insertBefore(li, item.nextSibling);
            }
        }
    }

    // Numbers and units

    // How a resolution in a CRS's units is shown and typed: {unit, factor} (typed value = resolution * factor)
    function displayUnit(units, native) {
        if (units === "m") return native < 1 ? {unit: "cm/px", factor: 100} : {unit: "m/px", factor: 1};
        if (units === "ftUS") return {unit: "US ft/px", factor: 1};
        if (units === "ft") return {unit: "ft/px", factor: 1};
        if (units === "deg") return {unit: "°/px", factor: 1};
        return {unit: (units || "units") + "/px", factor: 1};
    }

    // A number for a box or a line: at most `digits` significant digits, no trailing zeros
    function round(n, digits) {
        if (!isFinite(n)) return "";
        return String(parseFloat(n.toPrecision(digits || 4)));
    }

    function size(bytes) {
        var units = ["bytes", "KB", "MB", "GB", "TB"], i = 0;
        while (bytes >= 1024 && i < units.length - 1) {
            bytes /= 1024;
            i++;
        }
        return (i === 0 ? String(bytes) : round(bytes, 3)) + " " + units[i];
    }

    function crsName(crs) {
        if (!crs) return "";
        return crs.epsg ? (crs.name ? crs.name + " (EPSG:" + crs.epsg + ")" : "EPSG:" + crs.epsg) : (crs.name || "");
    }

    // The request's size and CRS from the dialog's choices: {params} or {error}. native: the full size in the chosen
    // CRS {resolution, width, height, units}
    function sizeParams(choices, native) {
        var params = {};
        if (choices.crs === "4326" || choices.crs === "3857") params.epsg = parseInt(choices.crs, 10);
        else if (choices.crs === "custom") {
            var epsg = parseInt(choices.epsg, 10);
            if (!/^\s*\d+\s*$/.test(choices.epsg || "") || !(epsg > 0)) return {error: "Type an EPSG code."};
            params.epsg = epsg;
        }
        if (choices.mode === "resolution" && choices.preset) {
            params.scale = choices.preset;
            return {params: params};
        }
        var value = parseFloat(choices.value);
        if (!(value > 0) || !isFinite(value)) return {error: "Type a number more than 0."};
        if (choices.mode === "percent") {
            if (value > 100) return {error: "100% is full size, the most."};
            params.scale = 100 / value;
        } else if (choices.mode === "longest") {
            if (!native) return {error: "Waiting for the orthophoto's size…"};
            var longest = Math.max(native.width, native.height);
            if (value > longest) return {error: "Full size is " + longest + " px, the most."};
            params.scale = longest / value;
        } else {
            if (!native) return {error: "Waiting for the orthophoto's size…"};
            params.resolution = value / displayUnit(native.units, native.resolution).factor;
        }
        return {params: params};
    }

    // The turn: the bearing of the image's up from grid north, clockwise, -180 to 180

    // A typed turn: degrees (a decimal comma too) from -180 to 180, or null
    function parseTurn(text) {
        var t = String(text === undefined || text === null ? "" : text).trim().replace(",", ".");
        if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return null;
        var n = parseFloat(t);
        return n >= -180 && n <= 180 ? n + 0 : null;
    }

    // An angle brought into -180 to 180 (one already there unchanged, to the last digit)
    function wrapTurn(deg) {
        if (deg > -180 && deg <= 180) return deg + 0;
        var n = ((deg + 180) % 360 + 360) % 360 - 180;
        return n === -180 && deg > 0 ? 180 : n + 0;
    }

    // Whether two turns are a whole number of quarter turns apart (export.py's _quarters_apart)
    function quartersApart(a, b) {
        var d = ((a - b) % 90 + 90) % 90;
        return Math.min(d, 90 - d) < 0.01;
    }

    // The turn in words: where up points and where north lands
    function turnSentence(turn) {
        if (!turn) return "North up.";
        var a = Math.abs(turn), deg = round(a, 6) + "\u00b0";
        if (a === 180) return "Up points south: north is straight down. Measured from the CRS's grid north.";
        return "Up points " + deg + " " + (turn > 0 ? "east" : "west") + " of north: north is " + deg + " to the " +
            (turn > 0 ? "left" : "right") + " of up. Measured from the CRS's grid north.";
    }

    // Remembered choices (this browser)

    function load(win) {
        var saved = {};
        try {
            saved = JSON.parse(win.localStorage.getItem(STORE) || "{}") || {};
        } catch (e) {
            saved = {};
        }
        var choices = {};
        Object.keys(DEFAULTS).forEach(function (k) {
            choices[k] = typeof saved[k] === typeof DEFAULTS[k] || (k === "preset" && saved[k] === null) ? saved[k] : DEFAULTS[k];
        });
        return choices;
    }

    function save(win, choices) {
        try {
            win.localStorage.setItem(STORE, JSON.stringify(choices));
        } catch (e) {
            // Private window or storage turned off: forgotten, the defaults next time
        }
    }

    // Talking to the server

    function request(doc, fetchFn, method, url, body, keepalive) {
        var options = {method: method, credentials: "same-origin", headers: {"X-CSRFToken": ui.csrfToken(doc)}};
        if (body !== undefined) {
            options.headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }
        if (keepalive) options.keepalive = true;
        return fetchFn(url, options).then(function (res) {
            return res.json().then(null, function () { return {}; }).then(function (data) {
                return {ok: res.ok, status: res.status, data: data || {}};
            });
        });
    }

    // The dialog

    function row(doc, label) {
        var r = el(doc, "div", "row form-group tweakui-export-row");
        r.appendChild(el(doc, "label", "col-sm-3 control-label", label));
        var body = el(doc, "div", "col-sm-9");
        r.appendChild(body);
        return {row: r, body: body};
    }

    function button(doc, className, text, iconClass) {
        var b = el(doc, "button", "btn " + className);
        b.type = "button";
        if (iconClass) {
            b.appendChild(el(doc, "i", iconClass));
            b.appendChild(doc.createTextNode(" "));
        }
        b.appendChild(el(doc, "span", null, text));
        return b;
    }

    // The Export dialog for a task: builds it and shows it. deps: fetch, jQuery ($, for the modal), navigate(url),
    // setTimeout, clearTimeout, now(). options (the 2D map's Export control): area (a GeoJSON Polygon in EPSG:4326),
    // rect (a rectangle drawn on the map, built at exactly its size and the image turned with it: {corner, width,
    // height, angle}),
    // areaLabel, tasks ([{id, name, ticked, outside}] of ids.project): a Tasks list, and with several ticked one
    // export of them all (one zip, on one pixel grid). Returns its controller (for tests)
    function openDialog(doc, win, ids, deps, options) {
        deps = deps || {};
        var fetchFn = deps.fetch || function (url, options) { return win.fetch(url, options); };
        var $ = deps.$ !== undefined ? deps.$ : win.jQuery;
        var navigate = deps.navigate || function (url) { win.location.href = url; };
        var later = deps.setTimeout || function (fn, ms) { return win.setTimeout(fn, ms); };
        var frame = deps.requestAnimationFrame || (win.requestAnimationFrame ?
            function (fn) { return win.requestAnimationFrame(fn); } : function (fn) { return later(fn, 16); });
        var cancelLater = deps.clearTimeout || function (t) { win.clearTimeout(t); };
        var now = deps.now || function () { return Date.now(); };
        options = options || {};
        var area = options.area || null;
        var rect = area && options.rect || null;
        var base = "/api/plugins/tweakui/export/" + encodeURIComponent(ids.project);
        var tasks = (options.tasks && options.tasks.length ? options.tasks : [{id: ids.task, ticked: true}]).map(function (t) {
            return {id: String(t.id), name: t.name || "", ticked: !!t.ticked && !t.outside, outside: !!t.outside};
        });
        if (!tasks.some(function (t) { return t.ticked; })) {
            tasks.forEach(function (t) { t.ticked = t.id === String(ids.task); });
        }

        // The ticked tasks' ids, in the list's order (the first sets the grid of a several-task export)
        function ticked() {
            return tasks.filter(function (t) { return t.ticked; }).map(function (t) { return t.id; });
        }
        function several() {
            return ticked().length > 1;
        }
        function taskApi(id) {
            return base + "/" + encodeURIComponent(id);
        }
        // One task's export of one layer (phase 2's), or the project's for several tasks or layers
        function many() {
            return several() || tickedLayers().length > 1;
        }
        function endpoint() {
            return many() ? base : taskApi(ticked()[0]);
        }
        function bodyOf(params, extra) {
            var b = Object.assign({}, extra || {}, params);
            if (area) b.area = area;
            if (rect) b.rect = rect;
            if (many()) b.tasks = ticked();
            return b;
        }
        function nameOf(id) {
            var t = tasks.filter(function (x) { return x.id === String(id); })[0];
            return (t && t.name) || (infos[id] && infos[id].name) || String(id);
        }

        var choices = load(win);
        // starting: Download clicked, the server not yet answered
        // keptFormat: the user's format while a task without RGB forces GeoTIFF (Raw)
        var infos = {}, natives = {}, dryTimer = null, drySeq = 0, job = null, closed = false, starting = false,
            keptFormat = null;

        // The markup: WebODM's FormDialog
        var modal = el(doc, "div", "modal form-dialog tweakui-export");
        modal.tabIndex = -1;
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-labelledby", "tweakui-export-title");
        var content = el(doc, "div", "modal-content");
        var dialog = el(doc, "div", "modal-dialog");
        dialog.appendChild(content);
        modal.appendChild(dialog);
        var header = el(doc, "div", "modal-header");
        var closeX = el(doc, "button", "close");
        closeX.type = "button";
        closeX.setAttribute("aria-label", "Close");
        closeX.appendChild(el(doc, "span", null, "×"));
        var title = el(doc, "h4", "modal-title", "Advanced Map Export");
        title.id = "tweakui-export-title";
        var subtitle = el(doc, "div", "tweakui-export-subtitle");
        header.appendChild(closeX);
        header.appendChild(title);
        header.appendChild(subtitle);
        content.appendChild(header);

        var body = el(doc, "div", "modal-body");
        var error = el(doc, "div", "alert alert-warning tweakui-export-error");
        error.hidden = true;
        var loading = el(doc, "p", "tweakui-export-loading");
        loading.appendChild(el(doc, "i", "fa fa-circle-notch fa-spin"));
        var reading = (options.layers || [])[0];
        loading.appendChild(doc.createTextNode(" Reading the " + (reading && reading !== "orthophoto" && LAYER_NAMES[reading] ?
            LAYER_NAMES[reading] : "orthophoto") + "…"));
        var form = el(doc, "div", "form-horizontal");
        form.hidden = true;
        body.appendChild(error);
        body.appendChild(loading);
        body.appendChild(form);
        content.appendChild(body);

        var about = el(doc, "p", "tweakui-export-about");
        form.appendChild(about);

        // Tasks: those whose orthophoto is on the map, the one under the area ticked, those it misses greyed
        var tasksRow = row(doc, "Tasks:");
        var taskBoxes = {};
        tasks.forEach(function (t) {
            var line = el(doc, "div", "checkbox tweakui-export-task" + (t.outside ? " disabled" : ""));
            var label = el(doc, "label");
            var box = el(doc, "input");
            box.type = "checkbox";
            box.checked = t.ticked;
            box.disabled = t.outside;
            var name = el(doc, "span", "tweakui-export-task-name", t.name || "…");
            var note = el(doc, "span", "tweakui-export-task-note text-muted", t.outside ? "outside the area" : "");
            label.appendChild(box);
            label.appendChild(doc.createTextNode(" "));
            label.appendChild(name);
            label.appendChild(doc.createTextNode(" "));
            label.appendChild(note);
            line.appendChild(label);
            tasksRow.body.appendChild(line);
            taskBoxes[t.id] = {box: box, name: name, note: note};
            box.addEventListener("change", ui.guard(NAME, function () {
                t.ticked = box.checked;
                tasksChanged();
            }));
        });
        tasksRow.row.hidden = tasks.length < 2;
        form.appendChild(tasksRow.row);

        // Size: the way, the box and its unit, the presets
        var sizeRow = row(doc, "Size:");
        var modeGroup = el(doc, "div", "btn-group tweakui-export-modes");
        modeGroup.setAttribute("role", "group");
        var modeButtons = {};
        MODES.forEach(function (m) {
            var b = button(doc, "btn-default btn-sm", m.label);
            b.setAttribute("data-mode", m.id);
            modeButtons[m.id] = b;
            modeGroup.appendChild(b);
        });
        var valueLine = el(doc, "div", "tweakui-export-value form-inline");
        var valueBox = el(doc, "input", "form-control");
        valueBox.type = "number";
        valueBox.min = "0";
        valueBox.step = "any";
        valueBox.setAttribute("aria-label", "Size");
        var unit = el(doc, "span", "tweakui-export-unit");
        valueLine.appendChild(valueBox);
        valueLine.appendChild(unit);
        var presets = el(doc, "div", "btn-group tweakui-export-presets");
        var presetButtons = {};
        PRESETS.forEach(function (k) {
            // A minus sign before the smaller sizes, so they read as shrinking the image, not enlarging it
            var b = button(doc, "btn-default btn-sm", k === 1 ? "Full" : "\u2212" + k + "x");
            b.setAttribute("data-preset", String(k));
            b.title = k === 1 ? "Full size" : k + " times smaller than full size";
            presetButtons[k] = b;
            presets.appendChild(b);
        });
        sizeRow.body.appendChild(modeGroup);
        sizeRow.body.appendChild(valueLine);
        sizeRow.body.appendChild(presets);
        form.appendChild(sizeRow.row);

        // CRS
        var crsRow = row(doc, "CRS:");
        var crsSelect = el(doc, "select", "form-control");
        crsSelect.setAttribute("aria-label", "CRS");
        CRS_CHOICES.forEach(function (c) {
            var o = el(doc, "option", null, c.label);
            o.value = c.id;
            crsSelect.appendChild(o);
        });
        var epsgBox = el(doc, "input", "form-control tweakui-export-epsg");
        epsgBox.type = "number";
        epsgBox.min = "1";
        epsgBox.placeholder = "EPSG";
        epsgBox.setAttribute("aria-label", "EPSG code");
        crsRow.body.appendChild(crsSelect);
        crsRow.body.appendChild(epsgBox);
        form.appendChild(crsRow.row);

        // Format
        var formatRow = row(doc, "Format:");
        var formatSelect = el(doc, "select", "form-control");
        formatSelect.setAttribute("aria-label", "Format");
        FORMATS.forEach(function (f) {
            var o = el(doc, "option", null, f.label);
            o.value = f.id;
            formatSelect.appendChild(o);
        });
        var formatHint = el(doc, "p", "tweakui-export-hint");
        var rgbHint = el(doc, "p", "tweakui-export-hint");
        rgbHint.hidden = true;
        // With other layers, the row is the Layers: the orthophoto's line, then each other layer's
        var orthoHead = el(doc, "label", "tweakui-export-layer-head");
        var orthoTick = el(doc, "input");
        orthoTick.type = "checkbox";
        orthoHead.appendChild(orthoTick);
        orthoHead.appendChild(doc.createTextNode(" Orthophoto"));
        orthoHead.hidden = true;
        var layerLines = el(doc, "div", "tweakui-export-layers");
        formatRow.body.appendChild(orthoHead);
        formatRow.body.appendChild(formatSelect);
        formatRow.body.appendChild(formatHint);
        formatRow.body.appendChild(rgbHint);
        formatRow.body.appendChild(layerLines);
        form.appendChild(formatRow.row);

        // Each layer's state: ticked, and for the others their format and colours ({color_map, hillshade, formula,
        // bands, rescale}: the map's layer's when opened from the map, else WebODM's starting colours)
        var startTicked = (options.layers && options.layers.length ? options.layers : ["orthophoto"]);
        var layers = {orthophoto: {ticked: startTicked.indexOf("orthophoto") !== -1, box: orthoTick}};
        orthoTick.checked = layers.orthophoto.ticked;

        function select(className, label, items) {
            var sel = el(doc, "select", "form-control " + className);
            sel.setAttribute("aria-label", label);
            items.forEach(function (item) {
                var o = el(doc, "option", null, item.label);
                o.value = String(item.id);
                sel.appendChild(o);
            });
            return sel;
        }

        // A layer's line, once the tasks are described: its checkbox, format, hint and colours
        function addLayer(id, info) {
            var formats = id === "plant" ? PLANT_FORMATS : ELEVATION_FORMATS;
            var paint = Object.assign({}, info.defaults || {}, (options.paints || {})[id] || {});
            var saved = (choices.layer_formats || {})[id];
            var st = layers[id] = {
                ticked: startTicked.indexOf(id) !== -1, formats: formats, name: info.name,
                format: formats.some(function (f) { return f.id === saved; }) ? saved : (id === "plant" ? "gtiff-cad" : "gtiff-raw"),
                color_map: paint.color_map, hillshade: paint.hillshade, formula: paint.formula, bands: paint.bands,
                rescale: paint.rescale ? String(paint.rescale).split(",").map(parseFloat) : null
            };
            st.line = el(doc, "div", "tweakui-export-layer");
            var head = el(doc, "label", "tweakui-export-layer-head");
            st.box = el(doc, "input");
            st.box.type = "checkbox";
            st.box.checked = st.ticked;
            head.appendChild(st.box);
            head.appendChild(doc.createTextNode(" " + info.name));
            st.line.appendChild(head);
            st.select = select("tweakui-export-layer-format", info.name + " format", formats);
            st.line.appendChild(st.select);
            st.hint = el(doc, "p", "tweakui-export-hint");
            st.line.appendChild(st.hint);
            st.colours = el(doc, "div", "tweakui-export-colours");
            if (id === "plant") {
                st.formulaSelect = select("tweakui-export-formula", "Formula", (info.formulas || []).map(function (f) {
                    return {id: f.id, label: f.id};
                }));
                st.colours.appendChild(st.formulaSelect);
            }
            st.cmapSelect = select("tweakui-export-cmap", "Colour Map", info.color_maps || []);
            st.colours.appendChild(st.cmapSelect);
            if (id !== "plant") {
                st.hillSelect = select("tweakui-export-hillshade", "Hillshade", HILLSHADES);
                st.colours.appendChild(st.hillSelect);
            }
            st.line.appendChild(st.colours);
            layerLines.appendChild(st.line);

            st.box.addEventListener("change", ui.guard(NAME, function () {
                st.ticked = st.box.checked;
                layersChanged();
            }));
            st.select.addEventListener("change", ui.guard(NAME, function () {
                st.format = st.select.value;
                choices.layer_formats = Object.assign({}, choices.layer_formats || {});
                choices.layer_formats[id] = st.format;
                layersChanged();
            }));
            st.cmapSelect.addEventListener("change", ui.guard(NAME, function () {
                st.color_map = st.cmapSelect.value;
                changed();
            }));
            if (st.hillSelect) {
                st.hillSelect.addEventListener("change", ui.guard(NAME, function () {
                    st.hillshade = parseFloat(st.hillSelect.value);
                    changed();
                }));
            }
            if (st.formulaSelect) {
                st.formulaSelect.addEventListener("change", ui.guard(NAME, function () {
                    st.formula = st.formulaSelect.value;
                    st.bands = "auto";
                    // The new formula's range, asked of WebODM again
                    st.rescale = null;
                    st.rescaleAsked = false;
                    layersChanged();
                }));
            }
        }

        // The ticked layers, in WebODM's map order
        function tickedLayers() {
            return LAYER_ORDER.filter(function (id) { return layers[id] && layers[id].ticked; });
        }

        // A layer's own inputs in a request: its format, and an elevation model's or Plant Health's colours
        function layerFields(id, rawOnly) {
            if (id === "orthophoto") return {format: rawOnly ? "gtiff-raw" : choices.format};
            var st = layers[id], f = {format: rawOnly ? "gtiff-raw" : st.format};
            if (st.color_map) f.color_map = st.color_map;
            if (st.rescale) f.rescale = st.rescale;
            if (id === "plant") {
                f.formula = st.formula;
                f.bands = st.bands || "auto";
            } else if (st.hillshade !== undefined && st.hillshade !== null) {
                f.hillshade = st.hillshade;
            }
            return f;
        }

        // The request's layers: the orthophoto alone as phase 2's, one other layer by its fields, several as a list
        function layerParams(rawOnly) {
            var ids = tickedLayers();
            if (ids.length === 1 && ids[0] === "orthophoto") return layerFields("orthophoto", rawOnly);
            if (ids.length === 1) return Object.assign({layer: ids[0]}, layerFields(ids[0], rawOnly));
            return {layers: ids.map(function (id) { return Object.assign({layer: id}, layerFields(id, rawOnly)); })};
        }

        // The range WebODM's map starts a painted layer's colours with (its metadata's 2nd to 98th percentile), for
        // the first ticked task, so an area is painted as the whole layer is
        function askRescale(id) {
            var st = layers[id];
            if (!st || st.rescale || st.rescaleAsked) return;
            var task = ticked()[0];
            if (!task) return;
            st.rescaleAsked = true;
            var url = "/api/projects/" + encodeURIComponent(ids.project) + "/tasks/" + encodeURIComponent(task) + "/" +
                (id === "plant" ? "orthophoto/metadata?formula=" + encodeURIComponent(st.formula) + "&bands=" +
                    encodeURIComponent(st.bands || "auto") : id + "/metadata");
            request(doc, fetchFn, "GET", url).then(ui.guard(NAME, function (r) {
                var stats = r.ok && r.data.statistics && r.data.statistics["1"];
                if (stats && stats.percentiles && stats.percentiles.length === 2) st.rescale = stats.percentiles.slice();
            }), function () { /* without it the server paints the area's own range */ });
        }

        // Turn: the dial (a compass card, its N where north lands on the image), the box, North Up, the sentence, the preview
        // and the North Arrow
        // following: the turn is the rectangle's (none sent: the server's answer says what it is) until the user
        // turns the dial; rectTurn: the rectangle's turn in the CRS's grid, from the last answer
        // previewTurn: the turn the preview shown was made at, so it turns with the dial until the next comes
        var turn = 0, previewUrl = null, previewSeq = 0, previewTurn = null, following = !!rect, rectTurn = null;
        var turnRow = row(doc, "Turn:");
        var turnLine = el(doc, "div", "tweakui-export-turn");
        // The face a nautical compass in the theme's colours (WebODM's theme-* classes, drawn in currentColor): its
        // card turns so the card's N points to north, under a fixed lubber mark at the top, the image's up, so the card
        // reads the turn under the mark
        var dial = el(doc, "div", "tweakui-export-dial theme-secondary theme-border theme-color-primary");
        var face = doc.createElementNS(SVG, "svg");
        face.setAttribute("viewBox", "-50 -50 100 100");
        face.setAttribute("aria-hidden", "true");
        dial.appendChild(face);
        dial.setAttribute("role", "slider");
        dial.setAttribute("tabindex", "0");
        dial.setAttribute("aria-label", "Turn");
        dial.setAttribute("aria-valuemin", "-180");
        dial.setAttribute("aria-valuemax", "180");
        function svg(name, attrs, parent) {
            var node = doc.createElementNS(SVG, name);
            Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
            parent.appendChild(node);
            return node;
        }
        var card = svg("g", {"class": "tweakui-export-dial-card"}, face);
        // Ticks every 5°, longer every 30°
        for (var deg = 0; deg < 360; deg += 5) {
            var rad = deg * Math.PI / 180, major = deg % 30 === 0, inner = major ? 38 : 42;
            svg("line", {x1: round(45 * Math.sin(rad), 3), y1: round(-45 * Math.cos(rad), 3), x2: round(inner * Math.sin(rad), 3),
                y2: round(-inner * Math.cos(rad), 3), "class": major ? "tweakui-export-dial-tick-major" : "tweakui-export-dial-tick"}, card);
        }
        // The rose: eight points, each a dark and a light half, the cardinal ones longer and drawn last; north's in the
        // theme's danger colour
        [45, 135, 225, 315, 90, 180, 270, 0].forEach(function (at) {
            var cardinal = at % 90 === 0, tip = cardinal ? 27 : 17, side = cardinal ? 4.5 : 3.5;
            var point = svg("g", {transform: "rotate(" + at + ")", "class": at === 0 ? "theme-color-button-danger" : ""}, card);
            svg("path", {d: "M0,-" + tip + " L0,0 L-" + side + ",-" + side + " Z", "class": "tweakui-export-dial-rose-dark"}, point);
            svg("path", {d: "M0,-" + tip + " L0,0 L" + side + ",-" + side + " Z", "class": "tweakui-export-dial-rose-light"}, point);
        });
        ["N", "E", "S", "W"].forEach(function (letter, i) {
            var label = svg("text", {x: "0", y: "-31", transform: "rotate(" + i * 90 + ")", "text-anchor": "middle",
                "dominant-baseline": "central", "class": "tweakui-export-dial-letter" + (i ? "" : " theme-color-button-danger")}, card);
            label.textContent = letter;
        });
        svg("circle", {cx: "0", cy: "0", r: "2.5", "class": "tweakui-export-dial-pivot"}, card);
        svg("path", {d: "M-5,-53 L5,-53 L0,-43 Z", "class": "tweakui-export-dial-lubber theme-color-button-primary"}, face);
        var turnBox = el(doc, "input", "form-control tweakui-export-turn-box");
        turnBox.type = "text";
        turnBox.setAttribute("inputmode", "decimal");
        turnBox.setAttribute("aria-label", "Turn in degrees");
        turnBox.value = "0";
        var degreeSign = el(doc, "span", "tweakui-export-unit", "\u00b0");
        var northUp = button(doc, "btn-default btn-sm tweakui-export-north-up", "North Up");
        var turnControls = el(doc, "div", "tweakui-export-turn-controls form-inline");
        turnControls.appendChild(turnBox);
        turnControls.appendChild(degreeSign);
        turnControls.appendChild(northUp);
        var turnText = el(doc, "p", "tweakui-export-hint tweakui-export-turn-text");
        var turnSide = el(doc, "div", "tweakui-export-turn-side");
        turnSide.appendChild(turnControls);
        turnSide.appendChild(turnText);
        var arrowLabel = el(doc, "label", "checkbox-inline tweakui-export-arrow");
        var arrowBox = el(doc, "input");
        arrowBox.type = "checkbox";
        arrowLabel.appendChild(arrowBox);
        arrowLabel.appendChild(doc.createTextNode(" North Arrow"));
        turnSide.appendChild(arrowLabel);
        turnLine.appendChild(dial);
        turnLine.appendChild(turnSide);
        var previewBox = el(doc, "div", "tweakui-export-preview theme-border theme-background-highlight");
        var previewImg = el(doc, "img");
        previewImg.alt = "Preview of the export";
        previewImg.hidden = true;
        var previewNote = el(doc, "span", "tweakui-export-preview-note text-muted", "Preview…");
        previewBox.appendChild(previewImg);
        previewBox.appendChild(previewNote);
        turnRow.body.appendChild(turnLine);
        turnRow.body.appendChild(previewBox);
        form.appendChild(turnRow.row);

        // Why the export can't be turned now ("" when it can): a ticked layer's format, or latitude and longitude
        function turnBlocked() {
            if (choices.crs === "4326") return DEGREES_REFUSAL;
            var ids = tickedLayers();
            for (var i = 0; i < ids.length; i++) {
                var fmt = ids[i] === "orthophoto" ? choices.format : layers[ids[i]].format;
                if (UNTURNED[fmt]) {
                    return (ids.length > 1 ? layerName(ids[i]) + ": " : "") + UNTURNED[fmt] +
                        " can't be turned: export it north up or as GeoTIFF";
                }
            }
            return "";
        }

        function renderTurn(fromBox) {
            var blocked = turnBlocked();
            card.setAttribute("transform", "rotate(" + (-turn) + ")");
            var spin = blocked || previewTurn === null ? 0 : wrapTurn(previewTurn - turn);
            previewImg.style.transform = Math.abs(spin) > 1e-6 ?
                "rotate(" + round(spin, 6) + "deg) scale(" + round(spinFit(spin), 4) + ")" : "";
            dial.setAttribute("aria-valuenow", String(turn));
            dial.setAttribute("aria-valuetext", turnSentence(turn));
            dial.setAttribute("aria-disabled", blocked ? "true" : "false");
            dial.setAttribute("tabindex", blocked || job || starting ? "-1" : "0");
            dial.classList.toggle("disabled", !!blocked);
            turnBox.disabled = northUp.disabled = !!blocked || !!job || starting;
            if (!fromBox) turnBox.value = String(round(turn, 6));
            turnText.textContent = blocked || turnSentence(turn) + rectNote();
            turnText.classList.toggle("text-warning", !!blocked);
            arrowBox.checked = !!choices.north_arrow;
            arrowLabel.hidden = !tickedLayers().some(function (id) {
                return ARROW_FORMATS.indexOf(id === "orthophoto" ? choices.format : layers[id].format) !== -1;
            });
        }

        // The preview turned by spin degrees shrunk to fit its box (the box around a turned image is larger)
        function spinFit(spin) {
            var w = previewImg.naturalWidth || 1, h = previewImg.naturalHeight || 1, a = spin * Math.PI / 180;
            var cos = Math.abs(Math.cos(a)), sin = Math.abs(Math.sin(a));
            return Math.min(w / (w * cos + h * sin), h / (w * sin + h * cos));
        }

        // What the turn does to a drawn rectangle: set by it, or cutting it from a box
        function rectNote() {
            if (!rect || rectTurn === null) return "";
            if (following) return rectTurn ? " Set by the rectangle." : "";
            if (quartersApart(turn, rectTurn)) return "";
            if (!rectTurn) return " The rectangle is cut from the box around it: North Up or quarter turns keep it exactly its size.";
            return " The rectangle is cut from the box around it: turn by quarter turns from its own " +
                round(rectTurn, 6) + "\u00b0 to keep it exactly its size.";
        }

        // A dragged or stepped turn within half a degree of the rectangle's quarter turns: that quarter turn
        function snapped(value) {
            if (rectTurn === null) return value;
            for (var k = -2; k <= 2; k++) {
                var target = wrapTurn(rectTurn + k * 90);
                if (Math.abs(wrapTurn(value - target)) < 0.5) return target;
            }
            return value;
        }

        function setTurn(value, fromBox, snap) {
            following = false;
            turn = wrapTurn(snap ? snapped(value) : value);
            renderTurn(fromBox);
            dryRun();
        }

        // A drag turns the card from where it is grabbed, DIAL_GAIN of a degree for each degree the pointer goes round
        // (not straight to the pointer: on a small dial that is twitchy), in whole degrees; near the middle, where the
        // pointer's angle jumps, it is ignored. Drawn once a frame; the size and the preview asked when it is let go
        var drag = null;
        function pointerAngle(e) {
            var box = dial.getBoundingClientRect();
            var dx = e.clientX - (box.left + box.width / 2), dy = e.clientY - (box.top + box.height / 2);
            if (Math.sqrt(dx * dx + dy * dy) < box.width * DIAL_DEAD) return null;
            return Math.atan2(dx, -dy) * 180 / Math.PI;
        }

        function dragMove(e) {
            var at = pointerAngle(e);
            if (at !== null && drag.last !== null) {
                if (!drag.moved) {
                    drag.moved = true;
                    following = false;
                    dropDryRun();
                    setResult("…", false);
                }
                drag.value -= DIAL_GAIN * wrapTurn(at - drag.last);
                if (!drag.frame) {
                    drag.frame = true;
                    frame(ui.guard(NAME, dragDraw));
                }
            }
            drag.last = at;
        }

        function dragDraw() {
            if (!drag) return;
            drag.frame = false;
            turn = wrapTurn(snapped(Math.round(drag.value)));
            renderTurn();
        }

        function dragEnd() {
            var done = drag;
            drag = null;
            dial.classList.remove("tweakui-export-dial-dragging");
            if (!done || !done.moved) return;
            turn = wrapTurn(snapped(Math.round(done.value)));
            renderTurn();
            dryRun();
        }

        function showPreview(text, url, madeAt) {
            previewTurn = url && typeof madeAt === "number" ? madeAt : null;
            if (previewUrl && previewUrl !== url && win.URL && win.URL.revokeObjectURL) win.URL.revokeObjectURL(previewUrl);
            previewUrl = url || null;
            previewImg.hidden = !url;
            if (url) previewImg.src = url;
            else previewImg.removeAttribute("src");
            previewNote.textContent = text || "";
            previewNote.hidden = !text;
            previewBox.classList.remove("tweakui-export-preview-waiting");
            renderTurn(true);
        }

        // The export as it will come out, asked of the server once its size is checked; a late answer is dropped
        function askPreview(params, madeAt) {
            if (!win.URL || !win.URL.createObjectURL || !win.Blob) return;
            var seq = ++previewSeq;
            previewBox.classList.add("tweakui-export-preview-waiting");
            var options = {method: "POST", credentials: "same-origin", headers: {"X-CSRFToken": ui.csrfToken(doc),
                "Content-Type": "application/json"}, body: JSON.stringify(bodyOf(params, {preview: true}))};
            fetchFn(endpoint(), options).then(function (res) {
                if (res.status !== 200) return null;
                return res.blob();
            }).then(ui.guard(NAME, function (blob) {
                if (seq !== previewSeq || closed) return;
                if (blob) showPreview("", win.URL.createObjectURL(blob), madeAt);
                else showPreview("No preview for this export.");
            }), ui.guard(NAME, function () {
                if (seq !== previewSeq || closed) return;
                showPreview("No preview (no answer from the server).");
            }));
        }

        // Background
        var backgroundRow = row(doc, "Background:");
        var backgrounds = {};
        ["white", "transparent"].forEach(function (b) {
            var label = el(doc, "label", "radio-inline");
            var radio = el(doc, "input");
            radio.type = "radio";
            radio.name = "tweakui-export-background";
            radio.value = b;
            backgrounds[b] = radio;
            label.appendChild(radio);
            label.appendChild(doc.createTextNode(" " + (b === "white" ? "White" : "Transparent")));
            backgroundRow.body.appendChild(label);
        });
        form.appendChild(backgroundRow.row);

        var result = el(doc, "p", "tweakui-export-result");
        result.setAttribute("aria-live", "polite");
        form.appendChild(result);

        // The footer: Cancel and Download, or the question while exporting
        var footer = el(doc, "div", "modal-footer");
        var actions = el(doc, "div", "pull-right tweakui-export-actions");
        var cancelButton = button(doc, "btn-default", "Cancel");
        var downloadButton = button(doc, "btn-primary save", "Download", "glyphicon glyphicon-download");
        actions.appendChild(cancelButton);
        actions.appendChild(downloadButton);
        var ask = el(doc, "div", "tweakui-export-ask");
        ask.hidden = true;
        ask.appendChild(el(doc, "span", "tweakui-export-question", "Stop the export?"));
        var keepButton = button(doc, "btn-default", "Keep Exporting");
        var stopButton = button(doc, "btn-danger", "Stop");
        ask.appendChild(keepButton);
        ask.appendChild(stopButton);
        footer.appendChild(actions);
        footer.appendChild(ask);
        content.appendChild(footer);

        // Showing the choices

        // The full size in the chosen CRS, for the ticked tasks (a several-task export's first file)
        function nativeKey() {
            return (choices.crs === "custom" ? "epsg:" + choices.epsg : choices.crs) + "|" + ticked().join(",") + "|" +
                tickedLayers().join(",");
        }

        function nativeNow() {
            return natives[nativeKey()] || null;
        }

        function showError(text) {
            error.textContent = text || "";
            error.hidden = !text;
        }

        function render() {
            var native = nativeNow();
            Object.keys(modeButtons).forEach(function (m) {
                var on = choices.mode === m;
                modeButtons[m].classList.toggle("active", on);
                modeButtons[m].setAttribute("aria-pressed", on ? "true" : "false");
            });
            presets.hidden = choices.mode !== "resolution";
            PRESETS.forEach(function (k) {
                presetButtons[k].classList.toggle("active", choices.mode === "resolution" && choices.preset === k);
            });
            if (choices.mode === "resolution") {
                var du = native ? displayUnit(native.units, native.resolution) : null;
                unit.textContent = du ? du.unit : "";
                if (choices.preset && native) valueBox.value = round(native.resolution * choices.preset * du.factor, 4);
                else if (!choices.preset) valueBox.value = choices.value;
            } else {
                unit.textContent = choices.mode === "percent" ? "%" : "px";
                valueBox.value = choices.value;
            }
            crsSelect.value = choices.crs;
            epsgBox.hidden = choices.crs !== "custom";
            epsgBox.value = choices.epsg;
            formatSelect.value = choices.format;
            var format = FORMATS.filter(function (f) { return f.id === choices.format; })[0] || FORMATS[0];
            formatHint.textContent = format.hint;
            var others = LAYER_ORDER.filter(function (id) { return id !== "orthophoto" && layers[id]; });
            orthoHead.hidden = !others.length;
            formatRow.row.querySelector(".control-label").textContent = others.length ? "Layers:" : "Format:";
            formatSelect.hidden = formatHint.hidden = !layers.orthophoto.ticked;
            others.forEach(function (id) {
                var st = layers[id];
                st.select.value = st.format;
                st.select.hidden = st.hint.hidden = !st.ticked;
                st.hint.textContent = (st.formats.filter(function (f) { return f.id === st.format; })[0] || {}).hint || "";
                var painted = PAINTED.indexOf(st.format) !== -1;
                st.colours.hidden = !st.ticked || (!painted && id !== "plant");
                st.cmapSelect.hidden = !painted;
                if (st.color_map) st.cmapSelect.value = st.color_map;
                if (st.hillSelect) {
                    st.hillSelect.hidden = !painted;
                    st.hillSelect.value = String(st.hillshade === undefined || st.hillshade === null ? 6 : st.hillshade);
                }
                if (st.formulaSelect && st.formula) st.formulaSelect.value = st.formula;
            });
            backgroundRow.row.hidden = !tickedLayers().some(function (id) {
                return BACKGROUND_FORMATS.indexOf(id === "orthophoto" ? choices.format : layers[id].format) !== -1;
            });
            backgrounds[choices.background === "transparent" ? "transparent" : "white"].checked = true;
            renderTurn();
        }

        function setResult(text, refused) {
            result.textContent = text;
            result.classList.toggle("alert", !!refused);
            result.classList.toggle("alert-warning", !!refused);
            downloadButton.disabled = !!refused || !!job || starting;
        }

        function params() {
            var p = sizeParams(choices, nativeNow());
            if (p.error) return p;
            Object.assign(p.params, layerParams(false));
            p.params.background = choices.background;
            // Following a rectangle: none (the server takes the rectangle's); otherwise the dial's, 0 too with a
            // rectangle (north up, not the rectangle's)
            if (!turnBlocked() && !following && (turn || rect)) p.params.turn = turn;
            if (choices.north_arrow) p.params.north_arrow = true;
            return p;
        }

        // A size check due or on its way, dropped
        function dropDryRun() {
            cancelLater(dryTimer);
            drySeq++;
        }

        // The choices kept for next time; the user's format, not GeoTIFF (Raw) forced by a task without RGB
        function remember() {
            save(win, keptFormat === null ? choices : Object.assign({}, choices, {format: keptFormat}));
        }

        // The output's size and name, asked of the server a moment after the last change
        function dryRun() {
            cancelLater(dryTimer);
            var p = params();
            if (p.error) {
                drySeq++;
                setResult(p.error, true);
                return;
            }
            setResult("…", false);
            var seq = ++drySeq;
            dryTimer = later(ui.guard(NAME, function () {
                request(doc, fetchFn, "POST", endpoint(), bodyOf(p.params, {dry_run: true})).then(ui.guard(NAME, function (r) {
                    if (seq !== drySeq || closed) return;
                    if (!r.ok) {
                        setResult(r.data.detail || "Error " + r.status, true);
                        previewSeq++;
                        showPreview("No preview for this export.");
                        return;
                    }
                    askPreview(p.params, typeof r.data.turn === "number" ? r.data.turn : 0);
                    rectTurn = typeof r.data.rect_turn === "number" ? r.data.rect_turn : null;
                    if (following && !turnBlocked() && typeof r.data.turn === "number") turn = r.data.turn;
                    renderTurn(!following);
                    if (r.data.parts) {
                        setResult(manyLines(r.data, r.data.turn), false);
                        return;
                    }
                    setResult(r.data.width + " x " + r.data.height + " px" + groundLine(r.data) + turnedLine(r.data.turn) +
                        ", about " + size(r.data.estimated_bytes) + " before compression: " + r.data.filename +
                        zLine([r.data]), false);
                }), ui.guard(NAME, function () {
                    if (seq !== drySeq || closed) return;
                    setResult("The size couldn't be checked (no answer from the server).", false);
                }));
            }), DRY_DELAY);
        }

        // A several-task dry run's lines: each task's size, the zip, the tasks the area misses
        function manyLines(d, turned) {
            var byLayer = tickedLayers().length > 1;
            var lines = d.parts.map(function (part) {
                return nameOf(part.task) + (byLayer ? ", " + layerName(part.layer) : "") + ": " + part.width + " x " +
                    part.height + " px";
            });
            lines.push("About " + size(d.estimated_bytes) + " before compression" + turnedLine(turned) + ": " + d.filename +
                zLine(d.parts));
            if (d.missed && d.missed.length) {
                lines.push("Not exported: " + d.missed.map(function (m) {
                    return m.task + " (" + m.reason.charAt(0).toLowerCase() + m.reason.slice(1) + ")";
                }).join(", "));
            }
            return lines.join("\n");
        }

        // ", turned 30°" when the export is turned
        function turnedLine(t) {
            return t ? ", turned " + round(t, 6) + "\u00b0" : "";
        }

        function layerName(id) {
            return (layers[id] && layers[id].name) || LAYER_NAMES[id] || id;
        }

        // The unit the elevations are given in, when an elevation model is in the export
        // ", 150 x 100 m": the image's size on the ground, in the CRS's unit (none in degrees)
        function groundLine(d) {
            var unit = GROUND_UNITS[d.units];
            if (!unit || !d.ground) return "";
            var two = function (n) { return String(parseFloat(n.toFixed(2))); };
            return ", " + two(d.ground[0]) + " x " + two(d.ground[1]) + " " + unit;
        }

        function zLine(parts) {
            var unitName = parts.map(function (part) { return part.z_units; }).filter(Boolean)[0];
            return unitName ? "\nElevations in " + (Z_UNITS[unitName] || unitName) + "." : "";
        }

        // The full size in another CRS, or of the area, or of several tasks (a dry run at full size), then the size
        // line
        function changed() {
            remember();
            render();
            if (!ticked().length || !tickedLayers().length) {
                dropDryRun();
                setResult(ticked().length ? "Tick at least one layer." : "Tick at least one task.", true);
                return;
            }
            var key = nativeKey();
            if (natives[key] || (choices.crs === "custom" && !/^\d+$/.test(choices.epsg))) {
                dryRun();
                return;
            }
            var p = sizeParams({crs: choices.crs, epsg: choices.epsg, mode: "percent", value: "100"}, null);
            setResult("…", false);
            var seq = ++drySeq;
            request(doc, fetchFn, "POST", endpoint(), bodyOf(Object.assign({}, p.params || {}, layerParams(true)),
                {dry_run: true}))
                .then(ui.guard(NAME, function (r) {
                    if (closed) return;
                    if (!r.ok) {
                        if (seq === drySeq) setResult(r.data.detail || "Error " + r.status, true);
                        return;
                    }
                    var first = r.data.parts ? r.data.parts[0] : r.data;
                    natives[key] = {resolution: r.data.resolution, width: first.width, height: first.height,
                        units: r.data.units};
                    if (seq !== drySeq) return;
                    render();
                    dryRun();
                }), ui.guard(NAME, function () {
                    if (!closed && seq === drySeq) setResult("The size couldn't be checked (no answer from the server).", false);
                }));
        }

        // Exporting

        function exporting(on) {
            [valueBox, crsSelect, epsgBox, formatSelect, orthoTick].forEach(function (c) { c.disabled = on; });
            LAYER_ORDER.forEach(function (id) {
                var st = layers[id];
                if (!st || id === "orthophoto") return;
                [st.box, st.select, st.cmapSelect, st.hillSelect, st.formulaSelect].forEach(function (c) {
                    if (c) c.disabled = on;
                });
            });
            tasks.forEach(function (t) { taskBoxes[t.id].box.disabled = on || t.outside || !!(infos[t.id] && infos[t.id].error); });
            Object.keys(modeButtons).forEach(function (m) { modeButtons[m].disabled = on; });
            PRESETS.forEach(function (k) { presetButtons[k].disabled = on; });
            backgrounds.white.disabled = backgrounds.transparent.disabled = on;
            arrowBox.disabled = on;
            renderTurn();
            downloadButton.disabled = on;
            downloadButton.firstChild.className = on ? "fa fa-circle-notch fa-spin" : "glyphicon glyphicon-download";
            if (!on) downloadButton.lastChild.textContent = "Download";
        }

        function progress(perc) {
            downloadButton.lastChild.textContent = "Exporting…" + (perc !== null && perc !== undefined ? " " + Math.round(perc) + "%" : "");
        }

        function cancelJob(keepalive) {
            if (!job) return;
            var id = job.id;
            job = null;
            win.removeEventListener("pagehide", onLeave);
            request(doc, fetchFn, "POST", "/api/workers/cancel/" + encodeURIComponent(id), undefined, keepalive)
                .then(null, function () { /* the server cleans up after 24 hours anyway */ });
        }

        function failed(text) {
            cancelJob(false);
            exporting(false);
            hideAsk();
            showError(text);
        }

        var onLeave = ui.guard(NAME, function () { cancelJob(true); });

        function check() {
            if (!job || closed) return;
            var current = job;
            if (now() > current.until) {
                failed("The export didn't finish: the server may have restarted. Try again.");
                return;
            }
            request(doc, fetchFn, "GET", "/api/workers/check/" + encodeURIComponent(current.id)).then(ui.guard(NAME, function (r) {
                if (job !== current) return;
                if (!r.ok) {
                    missed(current);
                    return;
                }
                current.misses = 0;
                if (r.data.error) {
                    failed(r.data.error);
                } else if (r.data.ready) {
                    job = null;
                    win.removeEventListener("pagehide", onLeave);
                    navigate("/api/workers/get/" + encodeURIComponent(current.id) + "?filename=" + encodeURIComponent(current.filename));
                    hide();
                } else {
                    if (typeof r.data.progress === "number") progress(r.data.progress);
                    current.timer = later(ui.guard(NAME, check), POLL);
                }
            }), ui.guard(NAME, function () { missed(current); }));
        }

        // A check unanswered or answered with an error (a restarting server): tried again, RETRIES times
        function missed(current) {
            if (job !== current) return;
            current.misses = (current.misses || 0) + 1;
            if (current.misses >= RETRIES) failed("Lost touch with the server. Try again.");
            else current.timer = later(ui.guard(NAME, check), POLL);
        }

        function download() {
            if (!ticked().length || !tickedLayers().length) return;
            var p = params();
            if (p.error) {
                setResult(p.error, true);
                return;
            }
            showError("");
            // A size check still due or on its way is dropped: its answer would enable Download again
            cancelLater(dryTimer);
            drySeq++;
            starting = true;
            exporting(true);
            progress(null);
            request(doc, fetchFn, "POST", endpoint(), bodyOf(p.params)).then(ui.guard(NAME, function (r) {
                starting = false;
                if (closed) {
                    // Closed while it started: the job is stopped, not left to run for nothing
                    if (r.ok && r.data.celery_task_id) {
                        request(doc, fetchFn, "POST", "/api/workers/cancel/" + encodeURIComponent(r.data.celery_task_id))
                            .then(null, function () { /* the server cleans up after 24 hours anyway */ });
                    }
                    return;
                }
                if (!r.ok) {
                    exporting(false);
                    showError(r.data.detail || "Error " + r.status);
                    return;
                }
                if (r.data.url) {
                    exporting(false);
                    navigate(r.data.url);
                    hide();
                    return;
                }
                job = {id: r.data.celery_task_id, filename: r.data.filename, misses: 0,
                    until: now() + (r.data.deadline || 3600) * 1000};
                win.addEventListener("pagehide", onLeave);
                job.timer = later(ui.guard(NAME, check), POLL);
            }), ui.guard(NAME, function () {
                starting = false;
                if (closed) return;
                exporting(false);
                showError("The export couldn't be started (no answer from the server). Try again.");
            }));
        }

        // Closing: asks first during an export

        function showAsk() {
            actions.hidden = true;
            ask.hidden = false;
            keepButton.focus();
        }

        function hideAsk() {
            actions.hidden = false;
            ask.hidden = true;
        }

        function hide() {
            if (closed) return;
            closed = true;
            cancelLater(dryTimer);
            if ($ && $.fn && $.fn.modal) $(modal).modal("hide");
            else removeModal();
        }

        function removeModal() {
            closed = true;
            showPreview("", null);
            if (modal.parentNode) modal.parentNode.removeChild(modal);
        }

        function requestClose() {
            if (job || starting) showAsk();
            else hide();
        }

        // Events

        closeX.addEventListener("click", ui.guard(NAME, requestClose));
        cancelButton.addEventListener("click", ui.guard(NAME, requestClose));
        keepButton.addEventListener("click", ui.guard(NAME, hideAsk));
        stopButton.addEventListener("click", ui.guard(NAME, function () {
            cancelJob(false);
            hide();
        }));
        downloadButton.addEventListener("click", ui.guard(NAME, download));
        modal.addEventListener("keydown", ui.guard(NAME, function (e) {
            if (e.key === "Escape" || e.key === "Esc") {
                e.preventDefault();
                e.stopPropagation();
                requestClose();
            }
        }));
        Object.keys(modeButtons).forEach(function (m) {
            modeButtons[m].addEventListener("click", ui.guard(NAME, function () {
                if (choices.mode === m) return;
                choices.mode = m;
                choices.preset = null;
                choices.value = m === "percent" ? "25" : m === "longest" ? String(longestDefault()) : valueBox.value;
                changed();
            }));
        });
        PRESETS.forEach(function (k) {
            presetButtons[k].addEventListener("click", ui.guard(NAME, function () {
                choices.preset = k;
                changed();
            }));
        });
        valueBox.addEventListener("input", ui.guard(NAME, function () {
            choices.value = valueBox.value;
            if (choices.mode === "resolution") choices.preset = null;
            remember();
            PRESETS.forEach(function (k) { presetButtons[k].classList.remove("active"); });
            dryRun();
        }));
        crsSelect.addEventListener("change", ui.guard(NAME, function () {
            choices.crs = crsSelect.value;
            changed();
        }));
        epsgBox.addEventListener("input", ui.guard(NAME, function () {
            choices.epsg = epsgBox.value;
            changed();
        }));
        formatSelect.addEventListener("change", ui.guard(NAME, function () {
            choices.format = formatSelect.value;
            changed();
        }));
        Object.keys(backgrounds).forEach(function (b) {
            backgrounds[b].addEventListener("change", ui.guard(NAME, function () {
                choices.background = b;
                changed();
            }));
        });
        turnBox.addEventListener("input", ui.guard(NAME, function () {
            var t = parseTurn(turnBox.value);
            turnControls.classList.toggle("has-error", t === null);
            if (t !== null) setTurn(t, true);
        }));
        turnBox.addEventListener("change", ui.guard(NAME, function () {
            turnControls.classList.remove("has-error");
            renderTurn();
        }));
        northUp.addEventListener("click", ui.guard(NAME, function () { setTurn(0); }));
        arrowBox.addEventListener("change", ui.guard(NAME, function () {
            choices.north_arrow = arrowBox.checked;
            changed();
        }));
        dial.addEventListener("pointerdown", ui.guard(NAME, function (e) {
            if (turnBlocked() || job || starting) return;
            e.preventDefault();
            drag = {id: e.pointerId, last: pointerAngle(e), value: turn, moved: false, frame: false};
            dial.classList.add("tweakui-export-dial-dragging");
            if (dial.setPointerCapture) dial.setPointerCapture(e.pointerId);
            dial.focus();
        }));
        dial.addEventListener("pointermove", ui.guard(NAME, function (e) {
            if (drag && drag.id === e.pointerId) dragMove(e);
        }));
        ["pointerup", "pointercancel"].forEach(function (type) {
            dial.addEventListener(type, ui.guard(NAME, function (e) {
                if (drag && drag.id === e.pointerId) dragEnd();
            }));
        });
        dial.addEventListener("keydown", ui.guard(NAME, function (e) {
            if (turnBlocked() || job || starting) return;
            var step = e.shiftKey ? 15 : 1, keys = {ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step,
                PageUp: 15, PageDown: -15};
            if (e.key === "Home") {
                e.preventDefault();
                setTurn(0);
            } else if (keys[e.key] !== undefined) {
                e.preventDefault();
                // To whole degrees, then the step
                setTurn(Math.round(turn) + keys[e.key], false, true);
            }
        }));

        function longestDefault() {
            var native = nativeNow();
            return native ? Math.round(Math.max(native.width, native.height) / 4) : 1000;
        }

        // Showing it

        doc.body.appendChild(modal);
        if ($ && $.fn && $.fn.modal) {
            $(modal).on("hidden.bs.modal", ui.guard(NAME, removeModal));
            $(modal).modal({backdrop: "static", keyboard: false, show: true});
        } else {
            modal.classList.add("in");
            modal.style.display = "block";
        }

        // A layer ticked or its format changed: its colours' range asked of WebODM when painted, then the size
        function layersChanged() {
            LAYER_ORDER.forEach(function (id) {
                var st = layers[id];
                if (st && id !== "orthophoto" && st.ticked && PAINTED.indexOf(st.format) !== -1) askRescale(id);
            });
            aboutLine();
            changed();
        }

        orthoTick.addEventListener("change", ui.guard(NAME, function () {
            layers.orthophoto.ticked = orthoTick.checked;
            layersChanged();
        }));

        // The dialog's first line: the first ticked layer (the orthophoto when ticked) of the first ticked task
        // that has it: its size, resolution and CRS
        function aboutLine() {
            var ids = ticked(), id = tickedLayers()[0] || "orthophoto", info = null, owner = null, ownerId = null;
            ids.forEach(function (t) {
                var described = infos[t];
                if (owner || !described || described.error) return;
                var layer = id === "orthophoto" ? described :
                    (described.layers || []).filter(function (l) { return l.id === id; })[0];
                if (layer) {
                    info = layer;
                    owner = described;
                    ownerId = t;
                }
            });
            if (!owner) return;
            var what = id === "orthophoto" ? "orthophoto" : info.name;
            var du = displayUnit(owner.crs.units, info.resolution);
            var line = info.width + " x " + info.height + " px at " + round(info.resolution * du.factor, 4) + " " +
                du.unit + ", " + crsName(owner.crs) + (owner.crop ? ". Cut to the task's crop." : ".");
            if (ids.length > 1) line = (ownerId === ids[0] ? "The first task's " : nameOf(ownerId) + "'s ") + what + ": " + line;
            else if (area || id !== "orthophoto") line = "The " + what + ": " + line;
            about.textContent = (area && options.areaLabel ? options.areaLabel + ". " : "") + line;
        }

        // The layers the listed tasks have, each a line (the first task with it gives its name, colours, formulas)
        function buildLayers() {
            LAYER_ORDER.forEach(function (id) {
                if (id === "orthophoto" || layers[id]) return;
                var info = null;
                tasks.forEach(function (t) {
                    var described = infos[t.id];
                    if (info || !described || described.error || !described.layers) return;
                    info = described.layers.filter(function (l) { return l.id === id; })[0] || null;
                });
                if (info) addLayer(id, info);
            });
            // A layer asked for that no task has: the orthophoto instead
            if (!tickedLayers().length) {
                layers.orthophoto.ticked = true;
                orthoTick.checked = true;
            }
        }

        // The ticked tasks' orthophoto: the dialog's line, the CRS choice, the formats they all can take
        function tasksChanged() {
            var ids = ticked(), first = infos[ids[0]];
            subtitle.textContent = ids.length > 1 ? ids.length + " tasks" : (first && first.name) || nameOf(ids[0] || "");
            if (first && !first.error) {
                CRS_CHOICES[0].label = (ids.length > 1 ? "The first task's: " : "The task's: ") + crsName(first.crs);
                crsSelect.options[0].textContent = CRS_CHOICES[0].label;
                aboutLine();
                var seed = "task|" + ids[0] + "|orthophoto";
                if (!area && ids.length === 1 && tickedLayers().join() === "orthophoto" && !natives[seed]) {
                    natives[seed] = {resolution: first.resolution, width: first.width, height: first.height,
                        units: first.crs.units};
                }
            }
            var plain = ids.filter(function (id) { return infos[id] && infos[id].rgb === false; });
            for (var i = 0; i < formatSelect.options.length; i++) {
                formatSelect.options[i].disabled = plain.length > 0 && formatSelect.options[i].value !== "gtiff-raw";
            }
            if (plain.length) {
                if (choices.format !== "gtiff-raw" && keptFormat === null) keptFormat = choices.format;
                choices.format = "gtiff-raw";
            } else if (keptFormat !== null) {
                choices.format = keptFormat;
                keptFormat = null;
            }
            rgbHint.hidden = !plain.length;
            rgbHint.textContent = ids.length > 1 ?
                plain.map(nameOf).join(", ") + (plain.length > 1 ? " have" : " has") +
                " no red, green and blue bands: only GeoTIFF (Raw) can take them all." :
                "This orthophoto has no red, green and blue bands: only GeoTIFF (Raw) can take it.";
            changed();
        }

        // Each listed task's orthophoto (its name, size and CRS), then the form for the ticked ones
        Promise.all(tasks.map(function (t) {
            return request(doc, fetchFn, "GET", taskApi(t.id)).then(function (r) {
                infos[t.id] = r.ok ? r.data : {error: r.data.detail || "Error " + r.status};
            }, function () {
                infos[t.id] = {error: "No answer from the server"};
            });
        })).then(ui.guard(NAME, function () {
            if (closed) return;
            loading.hidden = true;
            tasks.forEach(function (t) {
                var info = infos[t.id], entry = taskBoxes[t.id];
                if (info.error) {
                    t.ticked = false;
                    entry.box.checked = false;
                    entry.box.disabled = true;
                    entry.note.textContent = info.error;
                } else if (!t.outside) {
                    var du = displayUnit(info.crs.units, info.resolution);
                    entry.note.textContent = round(info.resolution * du.factor, 4) + " " + du.unit;
                }
                entry.name.textContent = t.name || (info && info.name) || t.id;
                if (info.name && !t.name) t.name = info.name;
            });
            var readable = tasks.some(function (t) { return !t.outside && !infos[t.id].error; });
            if (!readable) {
                var mine = infos[String(ids.task)] || infos[tasks[0].id];
                showError(mine.error === "No answer from the server" ?
                    "The orthophoto couldn't be read (no answer from the server)." : mine.error);
                downloadButton.hidden = true;
                return;
            }
            form.hidden = false;
            buildLayers();
            LAYER_ORDER.forEach(function (id) {
                var st = layers[id];
                if (st && id !== "orthophoto" && st.ticked && PAINTED.indexOf(st.format) !== -1) askRescale(id);
            });
            tasksChanged();
        }));
        render();

        return {modal: modal, choices: choices, download: download, requestClose: requestClose, hide: hide,
            job: function () { return job; }, elements: {valueBox: valueBox, crsSelect: crsSelect, epsgBox: epsgBox,
                formatSelect: formatSelect, result: result, error: error, about: about, downloadButton: downloadButton,
                cancelButton: cancelButton, closeX: closeX, keepButton: keepButton, stopButton: stopButton, ask: ask,
                actions: actions, modeButtons: modeButtons, presetButtons: presetButtons, backgrounds: backgrounds,
                backgroundRow: backgroundRow.row, subtitle: subtitle, unit: unit, taskBoxes: taskBoxes,
                tasksRow: tasksRow.row, rgbHint: rgbHint, orthoTick: orthoTick, orthoHead: orthoHead,
                formatRow: formatRow.row, turnRow: turnRow.row, dial: dial, card: card, turnBox: turnBox,
                northUp: northUp, turnText: turnText, arrowBox: arrowBox, arrowLabel: arrowLabel, previewImg: previewImg,
                previewNote: previewNote}, layers: layers, turn: function () { return turn; }};
    }

    function start(doc, win) {
        if (!ui.settingsOf(win).ortho_export) return;
        var open = function (ids, layer) { openDialog(doc, win, ids, {}, {layers: [layer || "orthophoto"]}); };
        addEntries(doc, open);
        if (!win.MutationObserver) return;
        // WebODM renders the menu with a task's row, the map's popup and the 3D view, and again on changes: the
        // entries are checked once a frame at most
        var pending = false, stopped = false;
        var observer = new win.MutationObserver(ui.guard(NAME, function () {
            if (pending || stopped) return;
            pending = true;
            (win.requestAnimationFrame || function (fn) { return win.setTimeout(fn, 16); })(ui.guard(NAME, function () {
                pending = false;
                // A check already due when the page was left does nothing
                if (!stopped) addEntries(doc, open);
            }));
        }));
        observer.observe(doc.body, {childList: true, subtree: true});
        win.addEventListener("pagehide", function () {
            stopped = true;
            observer.disconnect();
        });
    }

    return {start: start, SELECTORS: SELECTORS, idsOf: idsOf, addEntries: addEntries, displayUnit: displayUnit,
        sizeParams: sizeParams, round: round, size: size, load: load, save: save, openDialog: openDialog,
        parseTurn: parseTurn, wrapTurn: wrapTurn, turnSentence: turnSentence, quartersApart: quartersApart,
        LABEL: LABEL, ENTRY: ENTRY, STORE: STORE, POLL: POLL, RETRIES: RETRIES, DRY_DELAY: DRY_DELAY,
        DIAL_GAIN: DIAL_GAIN, DIAL_DEAD: DIAL_DEAD};
});
