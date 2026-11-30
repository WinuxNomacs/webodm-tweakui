// 2D Map > Advanced Map Export, on the 2D map: an Export button among the map's action buttons (bottom right)
// opens a panel to draw an area (a rectangle, a circle or a polygon) or take the whole orthophoto, then opens the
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

    // Leaflet's Earth radius (its CRS.Earth), so areas and circles match what the map measures
    var R = 6378137;
    var CIRCLE_POINTS = 64;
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
    var IDLE_HINT = "Draw an area to export, or export the whole orthophoto.";
    var EDIT_HINT = "Drag a corner to reshape it, the middle to move it.";

    // Geometry, on Leaflet's sphere

    function rad(d) { return d * Math.PI / 180; }
    function deg(r) { return r * 180 / Math.PI; }

    function distance(a, b) {
        var dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
        var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    }

    // The point `meters` from `from` towards `bearing` (degrees from north)
    function destination(from, meters, bearing) {
        var d = meters / R, t = rad(bearing), p1 = rad(from.lat), l1 = rad(from.lng);
        var p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(t));
        var l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
        return {lat: deg(p2), lng: deg(l2)};
    }

    // A circle as the polygon the engine takes: CIRCLE_POINTS points around the centre
    function circlePoints(center, radius, n) {
        n = n || CIRCLE_POINTS;
        var points = [];
        for (var i = 0; i < n; i++) points.push(destination(center, radius, i * 360 / n));
        return points;
    }

    // A ring's area on the sphere, in m² (as Leaflet.draw's geodesicArea)
    function geodesicArea(points) {
        var area = 0, n = points.length;
        if (n < 3) return 0;
        for (var i = 0; i < n; i++) {
            var p1 = points[i], p2 = points[(i + 1) % n];
            area += rad(p2.lng - p1.lng) * (2 + Math.sin(rad(p1.lat)) + Math.sin(rad(p2.lat)));
        }
        return Math.abs(area * R * R / 2);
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
    function drawer(L, map, win, onChange) {
        var doc = win.document;
        var box = map.getContainer();
        var now = function () { return Date.now(); };
        var kind = null;      // the kind being drawn
        var shape = null;     // the finished shape: {kind, a, b} (rectangle), {kind, center, radius}, {kind, points}
        var draft = null;     // while drawing: {start} (rectangle, circle), {points} (polygon)
        var press = null, lastTap = null, cursor = null, swallowUntil = 0;
        var paths = null, handles = [], saved = null;

        function pointsOf(s) {
            if (!s) return [];
            if (s.kind === "rectangle") {
                return [s.a, {lat: s.a.lat, lng: s.b.lng}, s.b, {lat: s.b.lat, lng: s.a.lng}];
            }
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
            var b = boxOf(corners);
            return {corners: corners, middle: {lat: (b.s + b.n) / 2, lng: (b.w + b.e) / 2}};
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
                handles.push(marker(p, "tweakui-ex-corner", function (to) { dragCorner(i, to); }));
            });
            var middle = marker(hp.middle, "tweakui-ex-middle", function (to) { dragMiddle(start, to); });
            middle.on("dragstart", function () { start = {shape: copy(shape), at: hp.middle}; });
            handles.push(middle);
        }

        function removeHandles() {
            handles.forEach(function (m) { map.removeLayer(m); });
            handles = [];
        }

        // Puts every handle but the one dragged where the shape now has it
        function placeHandles(skip) {
            var hp = handlePoints(shape), all = hp.corners.concat([hp.middle]);
            handles.forEach(function (m, i) {
                if (m !== skip && all[i]) m.setLatLng(all[i]);
            });
        }

        function copy(s) {
            return JSON.parse(JSON.stringify(s));
        }

        function dragCorner(i, to) {
            if (shape.kind === "rectangle") {
                // Corners a, (a.lat, b.lng), b, (b.lat, a.lng): the dragged one moves, the opposite stays, and each
                // keeps its number (the handles are in that order)
                if (i === 0) shape.a = {lat: to.lat, lng: to.lng};
                else if (i === 2) shape.b = {lat: to.lat, lng: to.lng};
                else if (i === 1) {
                    shape.a = {lat: to.lat, lng: shape.a.lng};
                    shape.b = {lat: shape.b.lat, lng: to.lng};
                } else {
                    shape.a = {lat: shape.a.lat, lng: to.lng};
                    shape.b = {lat: to.lat, lng: shape.b.lng};
                }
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
                shape.a = move(s.a);
                shape.b = move(s.b);
            } else if (s.kind === "circle") {
                shape.center = move(s.center);
            } else {
                shape.points = s.points.map(move);
            }
            paint(pointsOf(shape), true);
            placeHandles(handles[handles.length - 1]);
            onChange();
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

        function down(e) {
            if (!kind || onControl(e) || (e.button !== undefined && e.button !== 0)) return;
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
            if (!press || !draft) return;
            var s = kind === "rectangle" ? {kind: kind, a: draft.start, b: at} :
                {kind: kind, center: draft.start, radius: distance(draft.start, at)};
            paint(pointsOf(s), true);
        }

        function up(e) {
            if (!kind || !press) return;
            var p = press;
            press = null;
            swallowUntil = now() + SWALLOW;
            var at = latLngOf(e), moved = apart(p.at, pointOf(e)) >= TAP;
            if (kind === "rectangle") {
                if (moved) finish({kind: kind, a: p.latlng, b: at});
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
            takesClick: takesClick,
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
        b.title = "Advanced Map Export: an area or the whole orthophoto";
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

        var whole = button(doc, "btn-default btn-sm btn-block tweakui-ex-whole", "Whole Orthophoto", "far fa-image");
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
        var draw = drawer(L, map, win, render);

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
                hint.textContent = shape ? EDIT_HINT : IDLE_HINT;
            }
            shapeLine.hidden = !shape;
            if (shape) shapeLine.textContent = kindOf(shape.kind).label + ", " + formatArea(geodesicArea(draw.points()), unitSystem(win));
            finishButton.hidden = drawing !== "polygon";
            finishButton.disabled = draw.corners() < 3;
            clearButton.hidden = !shape;
            exportButton.hidden = !shape;
            actions.hidden = finishButton.hidden && clearButton.hidden;
        }

        function say(text) {
            message.textContent = text || "";
            message.hidden = !text;
        }

        // Opens the dialog for the area (null: the whole orthophoto)
        function exportFor(points, label) {
            var center = map.getCenter();
            var tasks = dialogTasks(mapTasks(map), points, {lat: center.lat, lng: center.lng});
            var top = tasks.filter(function (t) { return t.ticked; })[0];
            if (!top) {
                say(points ? "No orthophoto shown on the map is under the area." : "No orthophoto is shown on the map.");
                return;
            }
            say("");
            // The layers the top task shows, in the map's colours
            open({project: top.project, task: top.id},
                {area: points ? toGeoJSON(points) : null, areaLabel: label || "", tasks: tasks, layers: top.types,
                    paints: top.paints});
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
            if (draw.shape()) exportFor(draw.points(), shapeLine.textContent);
        }));
        render();

        return {
            panel: panel, draw: draw, show: show,
            toggle: function () { show(panel.hidden); },
            onToggle: function (fn) { onToggle = fn; },
            elements: {whole: whole, tools: toolButtons, hint: hint, shapeLine: shapeLine, finishButton: finishButton,
                clearButton: clearButton, exportButton: exportButton, message: message, closeX: closeX}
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
        geodesicArea: geodesicArea, formatArea: formatArea, toGeoJSON: toGeoJSON, mapTasks: mapTasks,
        dialogTasks: dialogTasks, drawer: drawer, controller: controller, addButton: addButton,
        CIRCLE_POINTS: CIRCLE_POINTS
    };
});
