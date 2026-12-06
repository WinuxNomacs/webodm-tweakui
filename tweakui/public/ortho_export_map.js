// 2D Map > Advanced Map Export, on the 2D map: an Export button among the map's action buttons (bottom right)
// opens a panel to draw an area (a rectangle, a circle or a polygon) or take the whole map, then opens the
// Export dialog (ortho_export.js, loaded first as window.TweakUI.orthoExport) for it, with the tasks whose orthophoto
// is on the map: WebODM's visible orthophoto layers (a project's map) and Ortho Overlays' ticked ones. A drawn shape
// can be moved and reshaped by its handles, and is gone on leaving the page. While drawing, the map doesn't pan on a
// drag and WebODM's layer popup doesn't open (PluginsAPI.Map.onHandleClick). Leaflet is the page's global. UMD, so
// Jest can load it.
(function (root, factory) {
    var node = typeof module === "object" && module.exports;
    var api = node ? factory(require("./core"), require("./ortho_export")) : factory(root.TweakUI, root.TweakUI.orthoExport);
    if (node) module.exports = api;
    else if (root.document) root.TweakUI.feature(root, "ortho_export", api.start);
})(typeof window !== "undefined" ? window : this, function (ui, dialog) {
    "use strict";

    // The WebODM elements it relies on, to check against a new WebODM: the 2D map's row of action buttons
    // (Map.jsx) and the Share button in it, which the Export button goes before
    var SELECTORS = {mapButtons: ".actionButtons", share: ".shareButton"};
    var NAME = "ortho_export";
    var el = ui.el;

    // The WGS84 ellipsoid (semi-major axis, flattening): lengths and areas are measured on it
    var A = 6378137, FLAT = 1 / 298.257223563, E2 = FLAT * (2 - FLAT);
    var CIRCLE_POINTS = 64;
    // The longest length that can be typed, in metres
    var MAX_LENGTH = 100000;
    // A rotation this near a quarter turn snaps to it, in degrees
    var SNAP = 1;
    // A press that moves less than this many pixels is a click (a tap); a polygon closes on a click this near its
    // first corner, or a second click this near the last within DOUBLE ms
    var TAP = 6, NEAR = 12, DOUBLE = 400;
    // The click a drawing's last press makes comes after it ends: taken for this long after
    var SWALLOW = 500;
    var KINDS = [
        {id: "rectangle", label: "Rectangle", icon: "fa fa-vector-square",
            hint: "Press and drag on the map. Esc cancels."},
        {id: "circle", label: "Circle", icon: "far fa-circle",
            hint: "Press at the centre and drag out the radius. Esc cancels."},
        {id: "polygon", label: "Polygon", icon: "fa fa-draw-polygon",
            hint: "Click each corner. Click the first corner, double-click or Finish to close it; Backspace takes " +
                "the last corner back, Esc cancels."}
    ];
    var IDLE_HINT = "Draw an area to export, or export the whole map.";
    var EDIT_HINT = "Drag a corner to reshape it, the middle to move it, the arrow beside it to turn it. Click a " +
        "length to type it.";
    var CIRCLE_HINT = "Drag the edge to resize it, the middle to move it. Click a length to type it.";
    // How far right of the middle handle the rotate handle sits, in pixels
    var ROTATE_OFFSET = 30;
    // The rotate handle: a curved double arrow
    var ROTATE_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 15a7 7 0 0 1 ' +
        '14 0" fill="none" stroke="currentColor" stroke-width="3"/><path d="M1 12.5h8l-4 6.5zM15 12.5h8l-4 6.5z" ' +
        'fill="currentColor"/></svg>';

    // Geometry, on Leaflet's sphere

    function rad(d) { return d * Math.PI / 180; }

    // The ellipsoid's radii of curvature at a latitude: along the meridian (m) and across it (n)
    function radii(lat) {
        var sin = Math.sin(rad(lat)), w = 1 - E2 * sin * sin;
        return {m: A * (1 - E2) / Math.pow(w, 1.5), n: A / Math.sqrt(w)};
    }

    // A flat frame at `at`, in metres east (x) and north (y), true to the ellipsoid at that point: a shape's lengths
    // and turns are worked out in one, at a site's scale
    function frame(at) {
        var r = radii(at.lat), kx = rad(1) * r.n * Math.cos(rad(at.lat)), ky = rad(1) * r.m;
        return {
            xy: function (p) { return {x: (p.lng - at.lng) * kx, y: (p.lat - at.lat) * ky}; },
            latLng: function (q) { return {lat: at.lat + q.y / ky, lng: at.lng + q.x / kx}; }
        };
    }

    // The distance between two points on the ellipsoid, in metres: in the flat frame at their middle, within a
    // millimetre over a few kilometres
    function distance(a, b) {
        var f = frame({lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2});
        var p = f.xy(a), q = f.xy(b);
        return Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y));
    }

    // The point `meters` from `from` towards `bearing` (degrees from north), corrected until distance() agrees
    function destination(from, meters, bearing) {
        var f = frame(from), t = rad(bearing), d = meters, to = from;
        for (var i = 0; i < 3; i++) {
            to = f.latLng({x: d * Math.sin(t), y: d * Math.cos(t)});
            var got = distance(from, to);
            if (!got || Math.abs(got - meters) < 1e-7) break;
            d *= meters / got;
        }
        return to;
    }

    // A point turned by `angle` (radians, counterclockwise) about the frame's origin
    function turn(q, angle) {
        var c = Math.cos(angle), sn = Math.sin(angle);
        // A quarter turn's sine and cosine exactly, so a rectangle turned by one stays square to the grid
        var k = Math.round(angle / (Math.PI / 2));
        if (Math.abs(angle - k * Math.PI / 2) < 1e-12) {
            k = ((k % 4) + 4) % 4;
            c = [1, 0, -1, 0][k];
            sn = [0, 1, 0, -1][k];
        }
        return {x: q.x * c - q.y * sn, y: q.x * sn + q.y * c};
    }

    // A circle as the polygon the engine takes: CIRCLE_POINTS points around the centre
    function circlePoints(center, radius, n) {
        n = n || CIRCLE_POINTS;
        var points = [];
        for (var i = 0; i < n; i++) points.push(destination(center, radius, i * 360 / n));
        return points;
    }

    // A ring's area on the ellipsoid, in m² (in the flat frame at its middle)
    function geodesicArea(points) {
        var n = points.length;
        if (n < 3) return 0;
        var f = frame(middleOf(points)), area = 0;
        var q = points.map(f.xy);
        for (var i = 0; i < n; i++) {
            var a = q[i], b = q[(i + 1) % n];
            area += a.x * b.y - b.x * a.y;
        }
        return Math.abs(area / 2);
    }

    // The middle of points' bounding box
    function middleOf(points) {
        var b = boxOf(points);
        return {lat: (b.s + b.n) / 2, lng: (b.w + b.e) / 2};
    }

    // A rectangle: its first corner (x, y), width w and height h (signed: east and north before turning) and angle
    // (radians, counterclockwise), in the flat frame at ref. Its corners in that frame, first corner first
    function rectXY(s) {
        return [[0, 0], [s.w, 0], [s.w, s.h], [0, s.h]].map(function (c) {
            var t = turn({x: c[0], y: c[1]}, s.angle);
            return {x: s.x + t.x, y: s.y + t.y};
        });
    }

    // A rectangle from the corner a drag starts at to the one it ends at
    function rectangle(a, b) {
        var q = frame(a).xy(b);
        return {kind: "rectangle", ref: {lat: a.lat, lng: a.lng}, x: 0, y: 0, w: q.x, h: q.y, angle: 0};
    }

    // A polygon's side `k` (from corner k to the next) set to `meters` by stretching: every corner past the side's
    // middle, along it, moves by the change, so a square outline stays square. The first corner stays: when it is
    // past the middle, the corners before the middle move the other way instead
    function stretch(points, k, meters) {
        var n = points.length, f = frame(points[0]), q = points.map(f.xy);
        for (var iter = 0; iter < 3; iter++) {
            var a = q[k], b = q[(k + 1) % n];
            var change = meters - distance(f.latLng(a), f.latLng(b));
            if (Math.abs(change) < 1e-7) break;
            var len = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
            if (!len) break;
            var u = {x: (b.x - a.x) / len, y: (b.y - a.y) / len};
            var far = [], near = [];
            q.forEach(function (p, j) {
                ((p.x - a.x) * u.x + (p.y - a.y) * u.y > len / 2 ? far : near).push(j);
            });
            var moving = far, sign = 1;
            if (far.indexOf(0) !== -1) {
                moving = near;
                sign = -1;
            }
            moving.forEach(function (j) { q[j] = {x: q[j].x + sign * change * u.x, y: q[j].y + sign * change * u.y}; });
        }
        return q.map(function (p, j) { return j === 0 ? points[0] : f.latLng(p); });
    }

    // Lengths in WebODM's unit system (Units.js): metres, feet, US survey feet
    var LENGTH_UNITS = {metric: {abbr: "m", meters: 1}, imperial: {abbr: "ft", meters: 0.3048},
        imperialUS: {abbr: "ft (US)", meters: 1200 / 3937}};

    function lengthUnit(system) {
        return LENGTH_UNITS[system] || LENGTH_UNITS.metric;
    }

    function lengthValue(meters, system) {
        return (meters / lengthUnit(system).meters).toFixed(2);
    }

    function formatLength(meters, system) {
        return lengthValue(meters, system) + " " + lengthUnit(system).abbr;
    }

    // A typed length (a comma for the decimal point too) in metres, or null when it isn't one
    function parseLength(text, system) {
        var t = String(text || "").trim();
        if (t.indexOf(",") !== -1 && t.indexOf(".") === -1) t = t.replace(",", ".");
        if (!/^\d*\.?\d+$|^\d+\.$/.test(t)) return null;
        var meters = parseFloat(t) * lengthUnit(system).meters;
        return meters > 0 && meters <= MAX_LENGTH ? meters : null;
    }

    function round3(n) { return String(parseFloat(n.toPrecision(3))); }

    // An area in WebODM's unit system (Units.js: metric, imperial, imperialUS): m² or ha, ft² or acres
    function formatArea(m2, system) {
        if (system === "imperial" || system === "imperialUS") {
            var foot = system === "imperialUS" ? 1200 / 3937 : 0.3048;
            var ft2 = m2 / (foot * foot);
            return ft2 < 43560 ? round3(ft2) + " ft²" : round3(ft2 / 43560) + " acres";
        }
        return m2 < 10000 ? round3(m2) + " m²" : round3(m2 / 10000) + " ha";
    }

    function unitSystem(win) {
        try {
            return win.localStorage.getItem("unit_system") || "metric";
        } catch (e) {
            return "metric";
        }
    }

    // A ring as the GeoJSON Polygon the engine takes (longitude first, closed)
    function toGeoJSON(points) {
        var ring = points.map(function (p) { return [p.lng, p.lat]; });
        ring.push(ring[0].slice());
        return {type: "Polygon", coordinates: [ring]};
    }

    function boxOf(points) {
        var b = {s: Infinity, w: Infinity, n: -Infinity, e: -Infinity};
        points.forEach(function (p) {
            b.s = Math.min(b.s, p.lat);
            b.n = Math.max(b.n, p.lat);
            b.w = Math.min(b.w, p.lng);
            b.e = Math.max(b.e, p.lng);
        });
        return b;
    }

    function boxOfBounds(bounds) {
        return {s: bounds.getSouth(), w: bounds.getWest(), n: bounds.getNorth(), e: bounds.getEast()};
    }

    function overlaps(a, b) {
        return a.s <= b.n && b.s <= a.n && a.w <= b.e && b.w <= a.e;
    }

    function contains(b, p) {
        return p.lat >= b.s && p.lat <= b.n && p.lng >= b.w && p.lng <= b.e;
    }

    // The tasks on the map

    // WebODM's raster layers, by their meta's type (Map.jsx)
    var TYPES = ["orthophoto", "plant", "dsm", "dtm"];
    var PAINT_KEYS = ["color_map", "hillshade", "rescale", "formula", "bands"];

    // A layer's colours from its tile URL's query (formula, bands, color_map, hillshade, rescale), as WebODM's Layers
    // panel passes them to its export
    function paintOf(url) {
        var out = {}, q = String(url || "").split("?")[1];
        if (!q) return out;
        q.split("&").forEach(function (pair) {
            var kv = pair.split("="), key = decodeURIComponent(kv[0] || "");
            if (PAINT_KEYS.indexOf(key) === -1 || kv.length < 2) return;
            var value = decodeURIComponent(kv.slice(1).join("=").replace(/\+/g, " "));
            if (value === "") return;
            out[key] = key === "hillshade" ? parseFloat(value) : value;
        });
        return out;
    }

    // The tasks with a layer on the map, the topmost first: WebODM's orthophoto, Plant Health, Surface Model and
    // Terrain Model layers (each with its task in its meta) that aren't hidden, and Ortho Overlays' orthophotos
    // (marked with their task). [{id, project, name, box, z, types: [shown layers], paints: {type: colours}}]
    function mapTasks(map) {
        var META = typeof Symbol === "function" ? Symbol.for("meta") : null;
        var list = [], seen = {};
        map.eachLayer(function (layer) {
            var meta = META ? layer[META] : null, task = null, type = null;
            if (meta && TYPES.indexOf(meta.type) !== -1 && meta.task) {
                task = meta.task;
                type = meta.type;
            } else if (layer.tweakuiTask) {
                task = layer.tweakuiTask;
                type = "orthophoto";
            }
            if (!task || !layer.options || !layer.options.bounds) return;
            if (typeof layer.isHidden === "function" && layer.isHidden()) return;
            var id = String(task.id), z = layer.options.zIndex || 0;
            var entry = seen[id];
            if (!entry) {
                entry = seen[id] = {id: id, project: String(task.project), name: task.name || "",
                    box: boxOfBounds(layer.options.bounds), z: z, types: [], paints: {}};
                list.push(entry);
            }
            entry.z = Math.max(entry.z, z);
            if (entry.types.indexOf(type) === -1) entry.types.push(type);
            if (type !== "orthophoto") entry.paints[type] = paintOf(layer._url);
        });
        list.forEach(function (t) {
            t.types.sort(function (a, b) { return TYPES.indexOf(a) - TYPES.indexOf(b); });
        });
        return list.sort(function (a, b) { return b.z - a.z; });
    }

    // The tasks for the dialog: the area's top task ticked (or the one under the map's centre, for the whole
    // orthophoto), only that task's project, those the area misses marked outside. [{id, project, name, ticked,
    // outside}], the ticked one first among equals
    function dialogTasks(tasks, area, center) {
        if (!tasks.length) return [];
        var box = area ? boxOf(area) : null;
        var top = null;
        tasks.forEach(function (t) {
            if (top) return;
            if (box ? overlaps(t.box, box) : contains(t.box, center)) top = t;
        });
        if (!top && !box) top = tasks[0];
        if (!top) return [];
        return tasks.filter(function (t) { return t.project === top.project; }).map(function (t) {
            return {id: t.id, project: t.project, name: t.name, ticked: t === top, outside: box ? !overlaps(t.box, box) : false,
                types: t.types || ["orthophoto"], paints: t.paints || {}};
        });
    }

    // Drawing

    // Draws one shape on the map and edits it. onChange() after every change. Returns its controller
    // The shape's lengths, the panel's fields: [{key, name, value (metres)}]. A rectangle's Width and Height, a
    // circle's Radius, Diameter and Circumference, a polygon's sides from its first corner
    function lengthsOf(s) {
        if (!s) return [];
        if (s.kind === "rectangle") {
            return [{key: "width", name: "Width", value: Math.abs(s.w)}, {key: "height", name: "Height", value: Math.abs(s.h)}];
        }
        if (s.kind === "circle") {
            return [{key: "radius", name: "Radius", value: s.radius}, {key: "diameter", name: "Diameter", value: 2 * s.radius},
                {key: "circumference", name: "Circumference", value: 2 * Math.PI * s.radius}];
        }
        var pts = s.points;
        return pts.map(function (p, i) {
            return {key: "side" + i, name: "Side " + (i + 1), value: distance(p, pts[(i + 1) % pts.length])};
        });
    }

    // The shape with one of its lengths set (metres): the first corner (a circle's centre) stays
    function withLength(s, key, meters) {
        var t = JSON.parse(JSON.stringify(s));
        if (s.kind === "rectangle") {
            if (key === "width") t.w = (s.w < 0 ? -1 : 1) * meters;
            else if (key === "height") t.h = (s.h < 0 ? -1 : 1) * meters;
        } else if (s.kind === "circle") {
            if (key === "radius") t.radius = meters;
            else if (key === "diameter") t.radius = meters / 2;
            else if (key === "circumference") t.radius = meters / (2 * Math.PI);
        } else {
            var k = parseInt(String(key).replace("side", ""), 10);
            if (k >= 0 && k < s.points.length) t.points = stretch(s.points, k, meters);
        }
        return t;
    }

    // The shape turned by `angle` (radians, counterclockwise) about the middle of its corners; a circle doesn't turn
    function turned(s, angle) {
        var t = JSON.parse(JSON.stringify(s));
        if (s.kind === "rectangle") {
            var f = frame(s.ref), c = f.xy(middleOf(rectXY(s).map(f.latLng)));
            var o = turn({x: s.x - c.x, y: s.y - c.y}, angle);
            t.x = c.x + o.x;
            t.y = c.y + o.y;
            t.angle = s.angle + angle;
        } else if (s.kind === "polygon") {
            var g = frame(middleOf(s.points));
            t.points = s.points.map(function (p) { return g.latLng(turn(g.xy(p), angle)); });
        }
        return t;
    }

    // An angle snapped to a quarter turn when within SNAP degrees of one
    function snapped(angle) {
        var k = Math.round(angle / (Math.PI / 2));
        // + 0: no -0 for a turn back to none
        return Math.abs(angle - k * Math.PI / 2) < rad(SNAP) ? k * Math.PI / 2 + 0 : angle;
    }

    // What the server needs to build a rectangle at exactly its size, the image turned with it: its first corner
    // ([longitude, latitude]), its width and height along its sides from there (metres, east and north before it is
    // turned) and its angle (degrees counterclockwise, 0 to 360; a quarter turn exactly)
    function exactRect(s) {
        if (!s || s.kind !== "rectangle") return null;
        var corner = frame(s.ref).latLng({x: s.x, y: s.y});
        var angle = ((s.angle * 180 / Math.PI) % 360 + 360) % 360, k = Math.round(angle / 90);
        if (Math.abs(angle - k * 90) < 1e-9) angle = (k % 4) * 90;
        return {corner: [corner.lng, corner.lat], width: s.w, height: s.h, angle: angle};
    }

    // The labels on the map: [{key, at, value, prefix, above}], a side's at its middle; a circle's, named by a letter:
    // its radius on the line from its centre to the edge handle, its diameter at the centre above the middle handle,
    // its circumference at its top
    function labelsOf(s, pts) {
        if (!s) return [];
        if (s.kind === "circle") {
            var d = lengthsOf(s);
            return [{key: "radius", at: destination(s.center, s.radius / 2, 90), value: d[0].value, prefix: "R: "},
                {key: "diameter", at: s.center, value: d[1].value, prefix: "D: ", above: true},
                {key: "circumference", at: destination(s.center, s.radius, 0), value: d[2].value, prefix: "C: "}];
        }
        var lengths = lengthsOf(s);
        return pts.map(function (p, i) {
            var q = pts[(i + 1) % pts.length];
            var key = s.kind === "rectangle" ? (i % 2 ? "height" : "width") : "side" + i;
            var value = s.kind === "rectangle" ? lengths[i % 2].value : lengths[i].value;
            return {key: key, at: {lat: (p.lat + q.lat) / 2, lng: (p.lng + q.lng) / 2}, value: value};
        });
    }

    function drawer(L, map, win, onChange, onPick) {
        var doc = win.document;
        var box = map.getContainer();
        var now = function () { return Date.now(); };
        var kind = null;      // the kind being drawn
        var shape = null;     // the finished shape: a rectangle (rectangle()), {kind, center, radius}, {kind, points}
        var draft = null;     // while drawing: {start} (rectangle, circle), {points} (polygon)
        var press = null, lastTap = null, cursor = null, swallowUntil = 0;
        var paths = null, handles = [], saved = null;
        var labels = [], diameter = null, rotator = null, picked = null;

        function pointsOf(s) {
            if (!s) return [];
            if (s.kind === "rectangle") return rectXY(s).map(frame(s.ref).latLng);
            if (s.kind === "circle") return circlePoints(s.center, s.radius);
            return s.points;
        }

        // The shape's two paths: a white halo under the line (both coloured by CSS), closed or not
        function paint(points, closed) {
            if (paths && paths.closed !== closed) unpaint();
            if (!points.length) {
                unpaint();
                return;
            }
            if (!paths) {
                var make = closed ? L.polygon : L.polyline;
                paths = {closed: closed,
                    halo: make(points, {className: "tweakui-ex-halo", interactive: false, fill: false}).addTo(map),
                    line: make(points, {className: "tweakui-ex-line", interactive: false, fill: closed}).addTo(map)};
            } else {
                paths.halo.setLatLngs(points);
                paths.line.setLatLngs(points);
            }
        }

        function unpaint() {
            if (!paths) return;
            map.removeLayer(paths.halo);
            map.removeLayer(paths.line);
            paths = null;
        }

        // Handles: the corners (a circle's edge) and the middle, Leaflet markers it drags with a mouse or a finger

        function handlePoints(s) {
            var corners;
            if (s.kind === "circle") {
                corners = [destination(s.center, s.radius, 90)];
                return {corners: corners, middle: s.center};
            }
            corners = pointsOf(s);
            return {corners: corners, middle: middleOf(corners)};
        }

        function marker(at, className, onDrag) {
            var m = L.marker(at, {draggable: true, keyboard: false,
                icon: L.divIcon({className: "tweakui-ex-handle " + className, iconSize: [22, 22]})}).addTo(map);
            m.on("drag", ui.guard(NAME, function () { onDrag(m.getLatLng()); }));
            m.on("dragend", ui.guard(NAME, function () {
                swallowUntil = now() + SWALLOW;
                onChange();
            }));
            return m;
        }

        function addHandles() {
            removeHandles();
            if (!shape) return;
            var hp = handlePoints(shape), start = null;
            hp.corners.forEach(function (p, i) {
                handles.push(marker(p, "tweakui-ex-corner" + (i === 0 && shape.kind !== "circle" ? " tweakui-ex-first" : ""),
                    function (to) { dragCorner(i, to); }));
            });
            var middle = marker(hp.middle, "tweakui-ex-middle", function (to) { dragMiddle(start, to); });
            middle.on("dragstart", function () { start = {shape: copy(shape), at: hp.middle}; });
            handles.push(middle);
            if (shape.kind !== "circle") addRotator();
            paintLabels();
        }

        function removeHandles() {
            handles.forEach(function (m) { map.removeLayer(m); });
            handles = [];
            if (rotator) map.removeLayer(rotator);
            rotator = null;
            unpaintLabels();
        }

        // Puts every handle but the one dragged where the shape now has it, and the labels
        function placeHandles(skip) {
            var hp = handlePoints(shape), all = hp.corners.concat([hp.middle]);
            handles.forEach(function (m, i) {
                if (m !== skip && all[i]) m.setLatLng(all[i]);
            });
            if (rotator && rotator !== skip) rotator.setLatLng(rotatorAt());
            paintLabels();
        }

        // The rotate handle, ROTATE_OFFSET pixels right of the middle handle (again after a zoom); dragging it turns
        // the shape about its middle by the angle the pointer sweeps
        function rotatorAt() {
            var c = map.latLngToContainerPoint(handlePoints(shape).middle);
            return map.containerPointToLatLng({x: c.x + ROTATE_OFFSET, y: c.y});
        }

        function addRotator() {
            var start = null;
            rotator = L.marker(rotatorAt(), {draggable: true, keyboard: false, title: "Turn",
                icon: L.divIcon({className: "tweakui-ex-handle tweakui-ex-rotate", iconSize: [26, 26], html: ROTATE_ICON})})
                .addTo(map);
            rotator.on("dragstart", ui.guard(NAME, function () {
                var c = map.latLngToContainerPoint(handlePoints(shape).middle);
                var p = map.latLngToContainerPoint(rotator.getLatLng());
                start = {shape: copy(shape), c: c, angle: Math.atan2(p.y - c.y, p.x - c.x)};
            }));
            rotator.on("drag", ui.guard(NAME, function () {
                if (!start) return;
                var p = map.latLngToContainerPoint(rotator.getLatLng());
                // The screen's y is down: a clockwise sweep on screen is a clockwise turn, negative in the frame
                var swept = Math.atan2(p.y - start.c.y, p.x - start.c.x) - start.angle;
                var next = turned(start.shape, -swept);
                if (next.kind === "rectangle") {
                    var target = snapped(start.shape.angle - swept);
                    next = turned(start.shape, target - start.shape.angle);
                    next.angle = target;
                }
                shape = next;
                paint(pointsOf(shape), true);
                placeHandles(rotator);
                onChange();
            }));
            rotator.on("dragend", ui.guard(NAME, function () {
                start = null;
                swallowUntil = now() + SWALLOW;
                rotator.setLatLng(rotatorAt());
                onChange();
            }));
        }

        if (map.on) {
            map.on("zoomend", ui.guard(NAME, function () {
                if (rotator && shape) rotator.setLatLng(rotatorAt());
            }));
        }

        // The lengths on the map, in WebODM's unit system; clicking one picks its field (onPick(key)). A circle's
        // diameter is shown on a line across it
        function paintLabels() {
            var system = unitSystem(win), wanted = labelsOf(shape, pointsOf(shape));
            if (labels.length !== wanted.length) {
                unpaintLabels();
                wanted.forEach(function (w) {
                    var m = L.marker(w.at, {keyboard: false, interactive: true,
                        icon: L.divIcon({className: "tweakui-ex-length", iconSize: [0, 0], html: "<span></span>"})}).addTo(map);
                    m.on("click", ui.guard(NAME, function () {
                        swallowUntil = now() + SWALLOW;
                        if (onPick) onPick(m.key);
                    }));
                    labels.push(m);
                });
            }
            wanted.forEach(function (w, i) {
                var m = labels[i];
                m.key = w.key;
                m.setLatLng(w.at);
                var el = m.getElement && m.getElement();
                var span = el && el.firstChild;
                m.text = (w.prefix || "") + formatLength(w.value, system);
                if (span) {
                    span.textContent = m.text;
                    span.classList.toggle("tweakui-ex-picked", w.key === picked);
                    span.classList.toggle("tweakui-ex-above", !!w.above);
                }
            });
            if (shape && shape.kind === "circle") {
                // The diameter's line across the circle, the radius's half of it to the edge handle
                var across = [destination(shape.center, shape.radius, 270), destination(shape.center, shape.radius, 90)];
                if (!diameter) diameter = L.polyline(across, {className: "tweakui-ex-diameter", interactive: false}).addTo(map);
                else diameter.setLatLngs(across);
            } else if (diameter) {
                map.removeLayer(diameter);
                diameter = null;
            }
        }

        function unpaintLabels() {
            labels.forEach(function (m) { map.removeLayer(m); });
            labels = [];
            if (diameter) map.removeLayer(diameter);
            diameter = null;
        }

        function copy(s) {
            return JSON.parse(JSON.stringify(s));
        }

        function dragCorner(i, to) {
            if (shape.kind === "rectangle") {
                // In the rectangle's own turned frame: the dragged corner moves, the opposite one stays, and each
                // keeps its number (the handles are in that order)
                var f = frame(shape.ref), q = f.xy(to), back = turn({x: q.x - shape.x, y: q.y - shape.y}, -shape.angle);
                var x0 = 0, y0 = 0, x1 = shape.w, y1 = shape.h;
                if (i === 0 || i === 3) x0 = back.x; else x1 = back.x;
                if (i === 0 || i === 1) y0 = back.y; else y1 = back.y;
                var o = turn({x: x0, y: y0}, shape.angle);
                shape.x += o.x;
                shape.y += o.y;
                shape.w = x1 - x0;
                shape.h = y1 - y0;
            } else if (shape.kind === "circle") {
                shape.radius = Math.max(distance(shape.center, to), 0.01);
            } else {
                shape.points[i] = {lat: to.lat, lng: to.lng};
            }
            paint(pointsOf(shape), true);
            placeHandles(handles[i]);
            onChange();
        }

        function dragMiddle(start, to) {
            if (!start) return;
            var dLat = to.lat - start.at.lat, dLng = to.lng - start.at.lng;
            var move = function (p) { return {lat: p.lat + dLat, lng: p.lng + dLng}; };
            var s = start.shape;
            if (s.kind === "rectangle") {
                shape.ref = move(s.ref);
            } else if (s.kind === "circle") {
                shape.center = move(s.center);
            } else {
                shape.points = s.points.map(move);
            }
            paint(pointsOf(shape), true);
            placeHandles(handles[handles.length - 1]);
            onChange();
        }

        // A length typed in the panel (metres), shown at once
        function setLength(key, meters) {
            if (!shape) return;
            shape = withLength(shape, key, meters);
            paint(pointsOf(shape), true);
            placeHandles(null);
            onChange();
        }

        // The field being edited: its labels on the map are marked
        function pick(key) {
            picked = key || null;
            if (shape) paintLabels();
        }

        // The map while drawing: no panning on a drag, no double-click zoom, no pinch (a finger draws)

        function hold() {
            saved = {};
            ["dragging", "doubleClickZoom", "touchZoom", "boxZoom"].forEach(function (h) {
                if (map[h] && map[h].enabled && map[h].enabled()) {
                    saved[h] = true;
                    map[h].disable();
                }
            });
            box.classList.add("tweakui-ex-drawing");
        }

        function release() {
            if (!saved) return;
            Object.keys(saved).forEach(function (h) { map[h].enable(); });
            saved = null;
            box.classList.remove("tweakui-ex-drawing");
        }

        // Pointer events on the map's container (mouse, pen and touch alike)

        function latLngOf(e) {
            return map.mouseEventToLatLng(e);
        }

        function pointOf(e) {
            return {x: e.clientX, y: e.clientY};
        }

        function apart(a, b) {
            return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
        }

        function screenOf(p) {
            var c = map.latLngToContainerPoint(p), r = box.getBoundingClientRect();
            return {x: c.x + r.left, y: c.y + r.top};
        }

        function onControl(e) {
            // Not a popup: drawing closes it, and none opens while drawing (a closed one fades out for a moment)
            return !!(e.target && e.target.closest && e.target.closest(".leaflet-control, .tweakui-ex-handle"));
        }

        // One pointer draws: a second finger landing or lifting mid-drag is ignored
        function other(e) {
            return !!press && press.id !== undefined && e.pointerId !== press.id;
        }

        function down(e) {
            if (!kind || other(e) || onControl(e) || (e.button !== undefined && e.button !== 0)) return;
            e.preventDefault();
            press = {at: pointOf(e), latlng: latLngOf(e), id: e.pointerId};
            if (box.setPointerCapture && e.pointerId !== undefined) {
                try {
                    box.setPointerCapture(e.pointerId);
                } catch (err) {
                    // A pointer the browser no longer has: drawn without capture
                }
            }
            if (kind !== "polygon") draft = {start: press.latlng};
        }

        function move(e) {
            if (!kind) return;
            var at = latLngOf(e);
            if (kind === "polygon") {
                cursor = at;
                if (draft && draft.points.length) paint(draft.points.concat([cursor]), false);
                return;
            }
            if (!press || !draft || other(e)) return;
            var s = kind === "rectangle" ? rectangle(draft.start, at) :
                {kind: kind, center: draft.start, radius: distance(draft.start, at)};
            paint(pointsOf(s), true);
        }

        function up(e) {
            if (!kind || !press || other(e)) return;
            var p = press;
            press = null;
            swallowUntil = now() + SWALLOW;
            var at = latLngOf(e), moved = apart(p.at, pointOf(e)) >= TAP;
            if (kind === "rectangle") {
                if (moved) finish(rectangle(p.latlng, at));
                else paint([], true);
                return;
            }
            if (kind === "circle") {
                if (moved) finish({kind: kind, center: p.latlng, radius: distance(p.latlng, at)});
                else paint([], true);
                return;
            }
            if (moved) return;
            tap(at, pointOf(e));
        }

        // A polygon's click: closes it on its first corner or a double click, else adds a corner
        function tap(at, screen) {
            var pts = draft.points, t = now();
            var double = lastTap && t - lastTap.t < DOUBLE && apart(lastTap.at, screen) < NEAR;
            lastTap = {t: t, at: screen};
            if (pts.length >= 3 && (apart(screenOf(pts[0]), screen) < NEAR || double)) {
                finishPolygon();
                return;
            }
            if (double) return;
            pts.push(at);
            paint(cursor ? pts.concat([cursor]) : pts, false);
            onChange();
        }

        function finishPolygon() {
            if (kind !== "polygon" || draft.points.length < 3) return false;
            finish({kind: "polygon", points: draft.points.slice()});
            return true;
        }

        function undo() {
            if (kind !== "polygon" || !draft.points.length) return;
            draft.points.pop();
            paint(draft.points.length ? draft.points.concat(cursor ? [cursor] : []) : [], false);
            onChange();
        }

        function key(e) {
            if (!kind) return;
            var target = e.target, tag = target && target.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
            if (e.key === "Escape" || e.key === "Esc") {
                e.preventDefault();
                cancel();
            } else if (e.key === "Backspace" && kind === "polygon") {
                e.preventDefault();
                undo();
            } else if (e.key === "Enter" && kind === "polygon") {
                e.preventDefault();
                finishPolygon();
            }
        }

        // Starting, finishing, clearing

        function begin(k) {
            stop();
            clear(true);
            // An open popup (a layer's) would take the presses over it
            if (map.closePopup) map.closePopup();
            kind = k;
            draft = k === "polygon" ? {points: []} : null;
            cursor = null;
            lastTap = null;
            hold();
            onChange();
        }

        function stop() {
            if (!kind) return;
            kind = null;
            draft = null;
            press = null;
            cursor = null;
            release();
        }

        function cancel() {
            if (!kind) return;
            stop();
            unpaint();
            onChange();
        }

        function finish(s) {
            stop();
            shape = s;
            paint(pointsOf(shape), true);
            addHandles();
            onChange();
        }

        function clear(quiet) {
            shape = null;
            unpaint();
            removeHandles();
            if (!quiet) onChange();
        }

        // The map's click: taken while drawing and just after (the click a drawing's press makes), so WebODM's
        // layer popup doesn't open
        function takesClick() {
            return !!kind || now() < swallowUntil;
        }

        // In the capture phase: Leaflet stops presses from leaving a popup (or one fading out) and its controls,
        // which onControl leaves out itself
        box.addEventListener("pointerdown", ui.guard(NAME, down), true);
        box.addEventListener("pointermove", ui.guard(NAME, move), true);
        box.addEventListener("pointerup", ui.guard(NAME, up), true);
        box.addEventListener("pointercancel", ui.guard(NAME, function () {
            press = null;
            if (kind && kind !== "polygon") paint([], true);
        }));
        doc.addEventListener("keydown", ui.guard(NAME, key));

        return {
            begin: begin, cancel: cancel, clear: function () { clear(false); }, finishPolygon: finishPolygon, undo: undo,
            takesClick: takesClick, setLength: setLength, pick: pick,
            lengths: function () { return lengthsOf(shape); },
            exactRect: function () { return exactRect(shape); },
            refresh: function () { if (shape) paintLabels(); },
            labels: function () { return labels; },
            rotator: function () { return rotator; },
            kind: function () { return kind; },
            shape: function () { return shape; },
            points: function () { return pointsOf(shape); },
            corners: function () { return draft && draft.points ? draft.points.length : 0; },
            handles: function () { return handles; },
            setClock: function (fn) { now = fn; }
        };
    }

    // The panel and its button

    function button(doc, className, text, iconClass) {
        var b = el(doc, "button", "btn " + className);
        b.type = "button";
        if (iconClass) {
            b.appendChild(el(doc, "i", iconClass));
            if (text) b.appendChild(doc.createTextNode(" "));
        }
        if (text) b.appendChild(el(doc, "span", null, text));
        return b;
    }

    // The Export button, put before WebODM's Share button in the row of action buttons (WebODM wraps each plugin's
    // in a div). Not through PluginsAPI's addActionButton: WebODM keeps only the buttons that answer first
    function addButton(doc, row, onClick) {
        if (!row || row.querySelector(".tweakui-ex-button")) return null;
        var wrap = el(doc, "div", "tweakui-ex-action");
        var b = button(doc, "btn-sm btn-secondary tweakui-ex-button", null, "fa fa-file-export");
        b.title = "Advanced Map Export: an area or the whole map";
        b.setAttribute("aria-label", "Advanced Map Export");
        b.setAttribute("aria-expanded", "false");
        b.addEventListener("click", ui.guard(NAME, onClick));
        wrap.appendChild(b);
        var share = null;
        for (var i = 0; i < row.children.length; i++) {
            var child = row.children[i];
            if (child.matches(SELECTORS.share) || child.querySelector(SELECTORS.share)) { share = child; break; }
        }
        row.insertBefore(wrap, share || row.lastElementChild);
        return b;
    }

    // The panel above the button: the tools, the hint, the shape and its actions. open(options) opens the dialog
    // (ortho_export.js's openDialog: ids, {area, areaLabel, tasks}). Returns its controller
    function controller(doc, win, L, map, host, open) {
        var panel = el(doc, "div", "tweakui-ex-panel theme-secondary theme-color-primary theme-border");
        panel.hidden = true;
        panel.setAttribute("role", "dialog");
        panel.setAttribute("aria-label", "Advanced Map Export");
        var head = el(doc, "div", "tweakui-ex-head theme-background-highlight");
        head.appendChild(el(doc, "span", "tweakui-ex-title", "Export"));
        var closeX = el(doc, "button", "close");
        closeX.type = "button";
        closeX.setAttribute("aria-label", "Close");
        closeX.appendChild(el(doc, "span", null, "×"));
        head.appendChild(closeX);
        panel.appendChild(head);
        var body = el(doc, "div", "tweakui-ex-body");
        panel.appendChild(body);

        var whole = button(doc, "btn-default btn-sm btn-block tweakui-ex-whole", "Whole Map", "far fa-image");
        body.appendChild(whole);
        var tools = el(doc, "div", "btn-group btn-group-justified tweakui-ex-tools");
        tools.setAttribute("role", "group");
        var toolButtons = {};
        KINDS.forEach(function (k) {
            var wrap = el(doc, "div", "btn-group");
            var b = button(doc, "btn-default btn-sm", k.label, k.icon);
            b.setAttribute("data-kind", k.id);
            b.setAttribute("aria-pressed", "false");
            toolButtons[k.id] = b;
            wrap.appendChild(b);
            tools.appendChild(wrap);
        });
        body.appendChild(tools);
        var hint = el(doc, "p", "tweakui-ex-hint", IDLE_HINT);
        hint.setAttribute("aria-live", "polite");
        body.appendChild(hint);
        var shapeLine = el(doc, "p", "tweakui-ex-shape");
        shapeLine.hidden = true;
        body.appendChild(shapeLine);
        // The shape's lengths, typed in WebODM's unit system; the shape follows each keystroke
        var lengthBox = el(doc, "div", "tweakui-ex-lengths");
        lengthBox.hidden = true;
        body.appendChild(lengthBox);
        var fields = [];
        var actions = el(doc, "div", "tweakui-ex-actions");
        var finishButton = button(doc, "btn-default btn-sm", "Finish", "fa fa-check");
        var clearButton = button(doc, "btn-default btn-sm", "Clear", "fa fa-times");
        var exportButton = button(doc, "btn-primary btn-sm", "Export Area", "fa fa-file-export");
        actions.appendChild(finishButton);
        actions.appendChild(clearButton);
        actions.appendChild(exportButton);
        body.appendChild(actions);
        var message = el(doc, "p", "tweakui-ex-message text-warning");
        message.hidden = true;
        body.appendChild(message);
        // Beside the map's container, not in it, so the map never sees its clicks. Not Leaflet's
        // disableClickPropagation: outside the map, the click it marks to skip is never the map's, and the map
        // would skip the next real one (WebODM's popup wouldn't open)
        host.appendChild(panel);

        var onToggle = function () {};
        var draw = drawer(L, map, win, render, function (key) { focusField(key); });

        function kindOf(id) {
            return KINDS.filter(function (k) { return k.id === id; })[0];
        }

        function render() {
            var drawing = draw.kind(), shape = draw.shape();
            Object.keys(toolButtons).forEach(function (k) {
                toolButtons[k].classList.toggle("active", drawing === k);
                toolButtons[k].setAttribute("aria-pressed", drawing === k ? "true" : "false");
            });
            if (drawing) {
                hint.textContent = kindOf(drawing).hint;
                if (drawing === "polygon" && draw.corners()) {
                    hint.textContent += " " + draw.corners() + (draw.corners() === 1 ? " corner." : " corners.");
                }
            } else {
                hint.textContent = shape ? (shape.kind === "circle" ? CIRCLE_HINT : EDIT_HINT) : IDLE_HINT;
            }
            shapeLine.hidden = !shape;
            if (shape) shapeLine.textContent = shapeLabel(shape);
            renderFields();
            finishButton.hidden = drawing !== "polygon";
            finishButton.disabled = draw.corners() < 3;
            clearButton.hidden = !shape;
            exportButton.hidden = !shape;
            actions.hidden = finishButton.hidden && clearButton.hidden;
        }

        // "Rectangle, 150.00 x 100.00 m, 1.5 ha", "Polygon, 0.8 ha": the panel's line and the dialog's
        function shapeLabel(shape) {
            var system = unitSystem(win), text = kindOf(shape.kind).label + ", ";
            if (shape.kind === "rectangle") {
                var l = draw.lengths(), u = lengthUnit(system);
                text += lengthValue(l[0].value, system) + " x " + lengthValue(l[1].value, system) + " " + u.abbr + ", ";
            } else if (shape.kind === "circle") {
                text += formatLength(draw.lengths()[1].value, system) + " across, ";
            }
            return text + formatArea(geodesicArea(draw.points()), system);
        }

        // A row per length: its name, a box and the unit. Rebuilt when the shape's lengths change in number or
        // kind; otherwise every box but the one being typed in shows the shape's length
        function renderFields() {
            var lengths = draw.kind() ? [] : draw.lengths(), system = unitSystem(win);
            var keys = lengths.map(function (l) { return l.key; }).join();
            if (keys !== fields.map(function (f) { return f.key; }).join()) {
                lengthBox.textContent = "";
                fields = lengths.map(function (l) {
                    var row = el(doc, "div", "tweakui-ex-length-row");
                    var id = "tweakui-ex-length-" + l.key;
                    var label = el(doc, "label", null, l.name);
                    label.setAttribute("for", id);
                    var input = el(doc, "input", "form-control input-sm");
                    input.type = "text";
                    input.id = id;
                    input.setAttribute("inputmode", "decimal");
                    input.setAttribute("autocomplete", "off");
                    var unit = el(doc, "span", "tweakui-ex-unit");
                    row.appendChild(label);
                    row.appendChild(input);
                    row.appendChild(unit);
                    lengthBox.appendChild(row);
                    var field = {key: l.key, row: row, input: input, unit: unit};
                    input.addEventListener("input", ui.guard(NAME, function () {
                        var meters = parseLength(input.value, unitSystem(win));
                        row.classList.toggle("has-error", meters === null);
                        if (meters !== null) draw.setLength(field.key, meters);
                    }));
                    input.addEventListener("focus", ui.guard(NAME, function () { draw.pick(field.key); }));
                    input.addEventListener("blur", ui.guard(NAME, function () {
                        draw.pick(null);
                        row.classList.remove("has-error");
                        render();
                    }));
                    input.addEventListener("keydown", ui.guard(NAME, function (e) {
                        if (e.key === "Enter") input.blur();
                    }));
                    return field;
                });
            }
            lengths.forEach(function (l, i) {
                var f = fields[i];
                f.unit.textContent = lengthUnit(system).abbr;
                if (doc.activeElement !== f.input) f.input.value = lengthValue(l.value, system);
            });
            lengthBox.hidden = !fields.length;
        }

        // A label clicked on the map: its box, ready to type over
        function focusField(key) {
            var f = fields.filter(function (x) { return x.key === key; })[0];
            if (!f) return;
            f.input.focus();
            f.input.select();
        }

        function say(text) {
            message.textContent = text || "";
            message.hidden = !text;
        }

        // Opens the dialog for the area (null: the whole map)
        function exportFor(points, label, rect) {
            var center = map.getCenter();
            var tasks = dialogTasks(mapTasks(map), points, {lat: center.lat, lng: center.lng});
            var top = tasks.filter(function (t) { return t.ticked; })[0];
            if (!top) {
                say(points ? "No layer shown on the map is under the area." : "No layer is shown on the map.");
                return;
            }
            say("");
            // The layers the top task shows, in the map's colours
            open({project: top.project, task: top.id},
                {area: points ? toGeoJSON(points) : null, rect: rect || null, areaLabel: label || "", tasks: tasks,
                    layers: top.types, paints: top.paints});
        }

        function show(on) {
            panel.hidden = !on;
            if (!on) {
                draw.cancel();
                draw.clear();
                say("");
            }
            onToggle(on);
            render();
        }

        // The header's Units menu, or the map's: the lengths and the area in the new unit
        doc.addEventListener("onUnitSystemChanged", ui.guard(NAME, function () {
            draw.refresh();
            render();
        }));
        closeX.addEventListener("click", ui.guard(NAME, function () { show(false); }));
        whole.addEventListener("click", ui.guard(NAME, function () {
            draw.cancel();
            exportFor(null, "");
        }));
        Object.keys(toolButtons).forEach(function (k) {
            toolButtons[k].addEventListener("click", ui.guard(NAME, function () {
                say("");
                if (draw.kind() === k) draw.cancel();
                else draw.begin(k);
            }));
        });
        finishButton.addEventListener("click", ui.guard(NAME, function () { draw.finishPolygon(); }));
        clearButton.addEventListener("click", ui.guard(NAME, function () { draw.clear(); }));
        exportButton.addEventListener("click", ui.guard(NAME, function () {
            if (draw.shape()) exportFor(draw.points(), shapeLine.textContent, draw.exactRect());
        }));
        render();

        return {
            panel: panel, draw: draw, show: show,
            toggle: function () { show(panel.hidden); },
            onToggle: function (fn) { onToggle = fn; },
            elements: {whole: whole, tools: toolButtons, hint: hint, shapeLine: shapeLine, finishButton: finishButton,
                clearButton: clearButton, exportButton: exportButton, message: message, closeX: closeX,
                lengthBox: lengthBox},
            fields: function () { return fields; }
        };
    }

    function start(doc, win) {
        var P = win.PluginsAPI;
        if (!ui.settingsOf(win).ortho_export || !P || !P.Map || !P.Map.didAddControls || !dialog) return;
        var current = null;
        // One click hook for the page: the map's drawer, while it draws, takes the map's clicks
        if (P.Map.onHandleClick) {
            P.Map.onHandleClick(ui.guard(NAME, function () { return !!(current && current.draw.takesClick()); }));
        }
        P.Map.didAddControls(ui.guard(NAME, function (args) {
            var L = win.L, map = args && args.map;
            var tiles = (args && args.tiles) || [];
            if (!L || !map) return;
            if (!tiles.some(function (t) { return t && TYPES.indexOf(t.type) !== -1; })) return;
            var box = map.getContainer();
            var host = box.parentNode;
            var row = host && host.querySelector(SELECTORS.mapButtons);
            if (!row) return;
            var c = controller(doc, win, L, map, host, function (ids, options) {
                dialog.openDialog(doc, win, ids, {}, options);
            });
            current = c;
            var b = addButton(doc, row, function () { c.toggle(); });
            c.onToggle(function (on) {
                if (!b) return;
                b.classList.toggle("active", on);
                b.setAttribute("aria-expanded", on ? "true" : "false");
            });
        }));
    }

    return {
        start: start, SELECTORS: SELECTORS, paintOf: paintOf, distance: distance, destination: destination, circlePoints: circlePoints,
        geodesicArea: geodesicArea, formatArea: formatArea, formatLength: formatLength, parseLength: parseLength,
        stretch: stretch, frame: frame, exactRect: exactRect, toGeoJSON: toGeoJSON, mapTasks: mapTasks,
        dialogTasks: dialogTasks, drawer: drawer, controller: controller, addButton: addButton,
        CIRCLE_POINTS: CIRCLE_POINTS
    };
});
