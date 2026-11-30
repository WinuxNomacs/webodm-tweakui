const core = require("../core");
const om = require("../ortho_export_map");

// A fake Leaflet map, 1 px = 0.00001° (y down), its container at the page's corner
function fakeMap() {
    const container = document.createElement("div");
    container.getBoundingClientRect = () => ({left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000});
    const host = document.createElement("div");
    host.appendChild(container);
    document.body.appendChild(host);
    const handler = () => {
        let on = true;
        return {enabled: () => on, enable: jest.fn(() => { on = true; }), disable: jest.fn(() => { on = false; })};
    };
    const layers = new Set();
    return {
        layers, host,
        getContainer: () => container,
        mouseEventToLatLng: e => ({lat: 30 - e.clientY * 1e-5, lng: -90 + e.clientX * 1e-5}),
        latLngToContainerPoint: p => ({x: (p.lng + 90) / 1e-5, y: (30 - p.lat) / 1e-5}),
        getCenter: () => ({lat: 29.995, lng: -89.995}),
        removeLayer: l => { layers.delete(l); },
        eachLayer: fn => [...layers].forEach(fn),
        dragging: handler(), doubleClickZoom: handler(), touchZoom: handler(), boxZoom: handler()
    };
}

function fakeL() {
    const path = kind => (latlngs, options) => {
        const l = {kind, latlngs, options, addTo(m) { m.layers.add(l); return l; }, setLatLngs(p) { l.latlngs = p; return l; }};
        return l;
    };
    const marker = (at, options) => {
        const handlers = {};
        const m = {
            at, options, marker: true,
            addTo(map) { map.layers.add(m); return m; },
            getLatLng: () => m.at,
            setLatLng(p) { m.at = p; return m; },
            on(ev, fn) { handlers[ev] = fn; return m; },
            fire(ev) { if (handlers[ev]) handlers[ev]({target: m}); },
            drag(to) { m.fire("dragstart"); m.at = to; m.fire("drag"); m.fire("dragend"); }
        };
        return m;
    };
    return {polygon: path("polygon"), polyline: path("polyline"), marker, divIcon: o => o};
}

const at = (x, y) => ({lat: 30 - y * 1e-5, lng: -90 + x * 1e-5});

function pointer(map, type, x, y, target) {
    const e = new MouseEvent(type, {clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true});
    (target || map.getContainer()).dispatchEvent(e);
    return e;
}

function drag(map, from, to) {
    pointer(map, "pointerdown", from[0], from[1]);
    pointer(map, "pointermove", (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
    pointer(map, "pointermove", to[0], to[1]);
    pointer(map, "pointerup", to[0], to[1]);
}

function tap(map, x, y) {
    pointer(map, "pointerdown", x, y);
    pointer(map, "pointerup", x, y);
}

function setup() {
    const map = fakeMap(), L = fakeL(), changes = jest.fn();
    const draw = om.drawer(L, map, window, changes);
    let t = 1000000;
    draw.setClock(() => t);
    return {map, L, draw, changes, tick: ms => { t += ms; }};
}

const paths = map => [...map.layers].filter(l => !l.marker);
const markers = map => [...map.layers].filter(l => l.marker);
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;

beforeAll(() => { core.install(window); });
beforeEach(() => { window.localStorage.clear(); });
afterEach(() => { document.body.innerHTML = ""; });

describe("drawing a rectangle", () => {
    test("press and drag draws it, with four corner handles and a middle one, and the map pans again after", () => {
        const {map, draw} = setup();
        draw.begin("rectangle");
        expect(map.dragging.enabled()).toBe(false);
        expect(map.doubleClickZoom.enabled()).toBe(false);
        expect(map.getContainer().classList.contains("tweakui-ex-drawing")).toBe(true);
        drag(map, [100, 100], [300, 200]);
        const s = draw.shape();
        expect(s.kind).toBe("rectangle");
        expect(draw.points()).toHaveLength(4);
        expect(near(s.a.lat, at(100, 100).lat) && near(s.b.lng, at(300, 200).lng)).toBe(true);
        expect(markers(map)).toHaveLength(5);
        expect(draw.kind()).toBeNull();
        expect(map.dragging.enabled()).toBe(true);
        expect(map.getContainer().classList.contains("tweakui-ex-drawing")).toBe(false);
        expect(paths(map).map(p => p.options.className).sort()).toEqual(["tweakui-ex-halo", "tweakui-ex-line"]);
    });

    test("a press that doesn't move draws nothing and keeps drawing", () => {
        const {map, draw} = setup();
        draw.begin("rectangle");
        tap(map, 100, 100);
        expect(draw.shape()).toBeNull();
        expect(draw.kind()).toBe("rectangle");
    });

    test("a press on one of the map's controls doesn't draw", () => {
        const {map, draw} = setup();
        const control = document.createElement("div");
        control.className = "leaflet-control";
        map.getContainer().appendChild(control);
        draw.begin("rectangle");
        pointer(map, "pointerdown", 100, 100, control);
        pointer(map, "pointermove", 300, 300);
        pointer(map, "pointerup", 300, 300);
        expect(draw.shape()).toBeNull();
    });

    test("a new shape replaces the last one", () => {
        const {map, draw} = setup();
        draw.begin("rectangle");
        drag(map, [100, 100], [300, 200]);
        draw.begin("circle");
        expect(draw.shape()).toBeNull();
        expect(markers(map)).toHaveLength(0);
        drag(map, [500, 500], [600, 500]);
        expect(draw.shape().kind).toBe("circle");
        expect(paths(map)).toHaveLength(2);
    });
});

describe("drawing a circle", () => {
    test("press at the centre and drag out the radius: a 64-point polygon, every point at the radius", () => {
        const {map, draw} = setup();
        draw.begin("circle");
        drag(map, [500, 500], [600, 500]);
        const s = draw.shape();
        const r = om.distance(at(500, 500), at(600, 500));
        expect(near(s.radius, r, 1e-6)).toBe(true);
        const points = draw.points();
        expect(points).toHaveLength(om.CIRCLE_POINTS);
        points.forEach(p => expect(Math.abs(om.distance(s.center, p) - r) / r).toBeLessThan(1e-6));
        // An edge handle and a middle one
        expect(markers(map)).toHaveLength(2);
    });
});

describe("drawing a polygon", () => {
    test("a click for each corner, then a click on the first corner closes it", () => {
        const {map, draw, tick} = setup();
        draw.begin("polygon");
        [[100, 100], [300, 100], [300, 300]].forEach(([x, y]) => { tap(map, x, y); tick(1000); });
        expect(draw.corners()).toBe(3);
        tap(map, 104, 103);
        expect(draw.shape().points).toHaveLength(3);
        expect(draw.kind()).toBeNull();
        expect(markers(map)).toHaveLength(4);
    });

    test("a double click closes it, without a corner for the second click", () => {
        const {map, draw, tick} = setup();
        draw.begin("polygon");
        [[100, 100], [300, 100], [300, 300], [100, 300]].forEach(([x, y]) => { tap(map, x, y); tick(1000); });
        tick(-900);
        tap(map, 101, 301);
        expect(draw.shape().points).toHaveLength(4);
    });

    test("Backspace takes the last corner back, Enter closes it, Esc cancels", () => {
        const {map, draw, tick} = setup();
        draw.begin("polygon");
        [[100, 100], [300, 100], [300, 300], [200, 400]].forEach(([x, y]) => { tap(map, x, y); tick(1000); });
        document.dispatchEvent(new KeyboardEvent("keydown", {key: "Backspace"}));
        expect(draw.corners()).toBe(3);
        document.dispatchEvent(new KeyboardEvent("keydown", {key: "Enter"}));
        expect(draw.shape().points).toHaveLength(3);

        draw.begin("polygon");
        tap(map, 500, 500);
        document.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}));
        expect(draw.kind()).toBeNull();
        expect(draw.shape()).toBeNull();
        expect(paths(map)).toHaveLength(0);
        expect(map.dragging.enabled()).toBe(true);
    });

    test("Finish with fewer than three corners does nothing", () => {
        const {map, draw, tick} = setup();
        draw.begin("polygon");
        tap(map, 100, 100);
        tick(1000);
        tap(map, 300, 100);
        expect(draw.finishPolygon()).toBe(false);
        expect(draw.kind()).toBe("polygon");
    });

    test("keys typed in a box are left alone", () => {
        const {map, draw, tick} = setup();
        draw.begin("polygon");
        tap(map, 100, 100);
        tick(1000);
        const input = document.createElement("input");
        document.body.appendChild(input);
        input.dispatchEvent(new KeyboardEvent("keydown", {key: "Backspace", bubbles: true}));
        expect(draw.corners()).toBe(1);
    });
});

describe("the map's clicks", () => {
    test("are taken while drawing and just after, so WebODM's popup doesn't open; not otherwise", () => {
        const {map, draw, tick} = setup();
        expect(draw.takesClick()).toBe(false);
        draw.begin("rectangle");
        expect(draw.takesClick()).toBe(true);
        drag(map, [100, 100], [300, 200]);
        expect(draw.takesClick()).toBe(true);
        tick(600);
        expect(draw.takesClick()).toBe(false);
    });
});

describe("editing", () => {
    test("a rectangle's corner moves with the opposite corner kept", () => {
        const {map, draw} = setup();
        draw.begin("rectangle");
        drag(map, [100, 100], [300, 200]);
        const [corner] = markers(map);
        const opposite = draw.points()[2];
        corner.drag(at(50, 50));
        const s = draw.shape();
        expect(s.a).toEqual(at(50, 50));
        expect(s.b).toEqual(opposite);
    });

    test("each corner of a rectangle follows the pointer through a whole drag, the opposite corner kept", () => {
        for (let i = 0; i < 4; i++) {
            const {map, draw} = setup();
            draw.begin("rectangle");
            drag(map, [100, 100], [300, 200]);
            const handle = markers(map)[i];
            const opposite = {...draw.points()[(i + 2) % 4]};
            const start = handle.getLatLng();
            handle.fire("dragstart");
            // A drag is many events: each one moves the same corner further out
            for (let step = 1; step <= 5; step++) {
                handle.at = {lat: start.lat + step * 0.0002 * (i < 2 ? 1 : -1), lng: start.lng + step * 0.0002 * (i === 0 || i === 3 ? -1 : 1)};
                handle.fire("drag");
            }
            handle.fire("dragend");
            const corners = draw.points();
            expect(corners[i]).toEqual(handle.at);
            expect(corners[(i + 2) % 4]).toEqual(opposite);
        }
    });

    test("the middle handle moves the whole shape", () => {
        const {map, draw} = setup();
        draw.begin("polygon");
        const clock = [1];
        draw.setClock(() => (clock[0] += 1000));
        [[100, 100], [300, 100], [300, 300]].forEach(([x, y]) => tap(map, x, y));
        draw.finishPolygon();
        const before = draw.points().map(p => ({...p}));
        const middle = markers(map)[3];
        const from = middle.getLatLng();
        middle.drag({lat: from.lat + 0.001, lng: from.lng - 0.002});
        draw.points().forEach((p, i) => {
            expect(near(p.lat, before[i].lat + 0.001)).toBe(true);
            expect(near(p.lng, before[i].lng - 0.002)).toBe(true);
        });
    });

    test("a circle's edge handle changes its radius; a polygon's corner moves alone", () => {
        const {map, draw, tick} = setup();
        draw.begin("circle");
        drag(map, [500, 500], [600, 500]);
        const edge = markers(map)[0];
        edge.drag(at(700, 500));
        expect(near(draw.shape().radius, om.distance(at(500, 500), at(700, 500)), 1e-6)).toBe(true);

        draw.begin("polygon");
        [[100, 100], [300, 100], [300, 300]].forEach(([x, y]) => { tap(map, x, y); tick(1000); });
        draw.finishPolygon();
        markers(map)[1].drag(at(400, 50));
        expect(draw.shape().points[1]).toEqual(at(400, 50));
        expect(draw.shape().points[0]).toEqual(at(100, 100));
    });
});

describe("areas and shapes", () => {
    test("a 100 m square is about a hectare, in WebODM's unit systems", () => {
        const sw = {lat: 30, lng: -90};
        const ne = om.destination(om.destination(sw, 100, 0), 100, 90);
        const square = [sw, {lat: sw.lat, lng: ne.lng}, ne, {lat: ne.lat, lng: sw.lng}];
        expect(Math.abs(om.geodesicArea(square) - 10000) / 10000).toBeLessThan(0.01);
        expect(om.formatArea(5000, "metric")).toBe("5000 m²");
        expect(om.formatArea(25000, "metric")).toBe("2.5 ha");
        expect(om.formatArea(1000, "imperial")).toBe("10800 ft²");
        expect(om.formatArea(10000, "imperial")).toBe("2.47 acres");
        expect(om.formatArea(10000, "imperialUS")).toBe("2.47 acres");
    });

    test("go to the engine as a closed GeoJSON ring, longitude first", () => {
        expect(om.toGeoJSON([{lat: 1, lng: 2}, {lat: 3, lng: 4}, {lat: 5, lng: 6}]))
            .toEqual({type: "Polygon", coordinates: [[[2, 1], [4, 3], [6, 5], [2, 1]]]});
    });
});

describe("the tasks on the map", () => {
    const bounds = (s, w, n, e) => ({getSouth: () => s, getWest: () => w, getNorth: () => n, getEast: () => e});
    const webodm = (type, task, z, hidden) => {
        const l = {options: {bounds: bounds(29.99, -90, 30, -89.99), zIndex: z}, isHidden: () => !!hidden};
        l[Symbol.for("meta")] = {type, task};
        return l;
    };

    test("are WebODM's visible orthophoto layers and Ortho Overlays', the topmost first", () => {
        const map = fakeMap();
        map.layers.add(webodm("orthophoto", {id: "a", project: 7}, 13));
        map.layers.add(webodm("dsm", {id: "a", project: 7}, 11));
        map.layers.add(webodm("orthophoto", {id: "b", project: 7}, 23, true));
        map.layers.add({options: {bounds: bounds(29.99, -90, 30, -89.99), zIndex: 101}, tweakuiTask: {id: "c", project: 7, name: "Field C"}});
        const tasks = om.mapTasks(map);
        expect(tasks.map(t => t.id)).toEqual(["c", "a"]);
        expect(tasks[0]).toMatchObject({project: "7", name: "Field C"});
    });

    test("a task's Plant Health, Surface Model and Terrain Model count, with their colours from the tile URL", () => {
        const map = fakeMap();
        map.layers.add(webodm("orthophoto", {id: "a", project: 7}, 13));
        const dsm = webodm("dsm", {id: "a", project: 7}, 11);
        dsm._url = "/api/projects/7/tasks/a/dsm/tiles/{z}/{x}/{y}.png?color_map=jet&hillshade=18&rescale=200%2C220&size=512";
        map.layers.add(dsm);
        const plant = webodm("plant", {id: "b", project: 7}, 24);
        plant._url = "/tiles?formula=NDVI%20(Blue)&bands=auto&color_map=rdylgn";
        map.layers.add(plant);
        const tasks = om.mapTasks(map);
        expect(tasks.map(t => [t.id, t.types])).toEqual([["b", ["plant"]], ["a", ["orthophoto", "dsm"]]]);
        expect(tasks[1].paints).toEqual({dsm: {color_map: "jet", hillshade: 18, rescale: "200,220"}});
        expect(tasks[0].paints.plant).toEqual({formula: "NDVI (Blue)", bands: "auto", color_map: "rdylgn"});
        expect(om.paintOf("/tiles/{z}/{x}/{y}.png")).toEqual({});
    });

    test("the dialog gets the top one under the area ticked, those it misses outside, only that project's", () => {
        const tasks = [
            {id: "c", project: "7", name: "C", box: {s: 29.99, w: -90, n: 30, e: -89.99}, z: 101},
            {id: "a", project: "7", name: "A", box: {s: 29.9, w: -89.9, n: 29.91, e: -89.89}, z: 13},
            {id: "x", project: "8", name: "X", box: {s: 29.99, w: -90, n: 30, e: -89.99}, z: 5}
        ];
        const area = [{lat: 29.995, lng: -89.995}, {lat: 29.996, lng: -89.995}, {lat: 29.996, lng: -89.994}];
        expect(om.dialogTasks(tasks, area, null)).toEqual([
            {id: "c", project: "7", name: "C", ticked: true, outside: false, types: ["orthophoto"], paints: {}},
            {id: "a", project: "7", name: "A", ticked: false, outside: true, types: ["orthophoto"], paints: {}}
        ]);
        // The whole map: the task under the map's centre
        expect(om.dialogTasks(tasks, null, {lat: 29.905, lng: -89.895}).filter(t => t.ticked).map(t => t.id)).toEqual(["a"]);
        // An area under none
        expect(om.dialogTasks(tasks, [{lat: 0, lng: 0}, {lat: 0.1, lng: 0}, {lat: 0.1, lng: 0.1}], null)).toEqual([]);
    });
});

describe("the panel", () => {
    function panel() {
        const map = fakeMap(), L = fakeL(), open = jest.fn();
        const layer = {options: {bounds: {getSouth: () => 29.99, getWest: () => -90, getNorth: () => 30, getEast: () => -89.99}, zIndex: 13}};
        layer[Symbol.for("meta")] = {type: "orthophoto", task: {id: "abc", project: 7}};
        map.layers.add(layer);
        const c = om.controller(document, window, L, map, map.host, open);
        return {map, c, open, e: c.elements};
    }

    test("a tool draws, the shape's line shows its area, and Export Area opens the dialog for it", () => {
        const {map, c, open, e} = panel();
        c.show(true);
        e.tools.rectangle.click();
        expect(e.tools.rectangle.getAttribute("aria-pressed")).toBe("true");
        expect(e.hint.textContent).toContain("Press and drag");
        drag(map, [100, 100], [300, 200]);
        expect(e.shapeLine.hidden).toBe(false);
        expect(e.shapeLine.textContent).toBe("Rectangle, 2.15 ha");
        expect(e.exportButton.hidden).toBe(false);
        e.exportButton.click();
        expect(open).toHaveBeenCalledTimes(1);
        const [ids, options] = open.mock.calls[0];
        expect(ids).toEqual({project: "7", task: "abc"});
        expect(options.area.type).toBe("Polygon");
        expect(options.area.coordinates[0]).toHaveLength(5);
        expect(options.areaLabel).toBe(e.shapeLine.textContent);
        expect(options.tasks).toEqual([{id: "abc", project: "7", name: "", ticked: true, outside: false,
            types: ["orthophoto"], paints: {}}]);
        expect(options.layers).toEqual(["orthophoto"]);
    });

    test("the area shows in acres in the imperial systems", () => {
        const {map, c, e} = panel();
        window.localStorage.setItem("unit_system", "imperial");
        c.show(true);
        e.tools.rectangle.click();
        drag(map, [100, 100], [300, 200]);
        expect(e.shapeLine.textContent).toBe("Rectangle, 5.3 acres");
    });

    test("Whole Map opens the dialog without an area; Clear and closing remove the shape", () => {
        const {map, c, open, e} = panel();
        c.show(true);
        expect(e.whole.textContent.trim()).toBe("Whole Map");
        e.whole.click();
        expect(open.mock.calls[0][1].area).toBeNull();
        e.tools.circle.click();
        drag(map, [500, 500], [600, 500]);
        e.clearButton.click();
        expect(c.draw.shape()).toBeNull();
        e.tools.circle.click();
        drag(map, [500, 500], [600, 500]);
        c.show(false);
        expect(c.draw.shape()).toBeNull();
        expect(c.panel.hidden).toBe(true);
    });

    test("an area under no layer says so instead of opening the dialog", () => {
        const {map, c, open, e} = panel();
        c.show(true);
        e.tools.rectangle.click();
        drag(map, [100, 5000], [300, 5200]);
        e.exportButton.click();
        expect(open).not.toHaveBeenCalled();
        expect(e.message.hidden).toBe(false);
        expect(e.message.textContent).toBe("No layer shown on the map is under the area.");
    });

    test("the polygon's Finish shows while drawing one, enabled from three corners", () => {
        const {map, c, e} = panel();
        c.show(true);
        e.tools.polygon.click();
        expect(e.finishButton.hidden).toBe(false);
        expect(e.finishButton.disabled).toBe(true);
        const t = [1];
        c.draw.setClock(() => (t[0] += 1000));
        [[100, 100], [300, 100], [300, 300]].forEach(([x, y]) => tap(map, x, y));
        expect(e.finishButton.disabled).toBe(false);
        expect(e.hint.textContent).toContain("3 corners.");
        e.finishButton.click();
        expect(c.draw.shape().kind).toBe("polygon");
        expect(e.finishButton.hidden).toBe(true);
    });

    test("the tool's button again cancels the drawing", () => {
        const {c, e} = panel();
        c.show(true);
        e.tools.circle.click();
        e.tools.circle.click();
        expect(c.draw.kind()).toBeNull();
    });
});

describe("the button and the page", () => {
    test("the button goes before WebODM's Share button", () => {
        document.body.innerHTML = '<div class="actionButtons"><div><button class="shareButton"></button></div><div class="switch"></div></div>';
        const row = document.querySelector(".actionButtons");
        const b = om.addButton(document, row, jest.fn());
        expect(row.children[0].contains(b)).toBe(true);
        expect(om.addButton(document, row, jest.fn())).toBeNull();
    });

    function page(settings) {
        window.TweakUI.settings = settings;
        const hooks = {};
        window.PluginsAPI = {Map: {
            didAddControls: jest.fn(fn => { hooks.controls = fn; }),
            onHandleClick: jest.fn(fn => { hooks.click = fn; })
        }};
        window.L = fakeL();
        return hooks;
    }

    afterEach(() => { delete window.PluginsAPI; delete window.L; });

    test("nothing while the setting is off", () => {
        const hooks = page({ortho_export: false});
        om.start(document, window);
        expect(hooks.controls).toBeUndefined();
        expect(hooks.click).toBeUndefined();
    });

    test("a map with an orthophoto gets the button and the panel; the click hook takes clicks only while drawing", () => {
        const hooks = page({ortho_export: true});
        om.start(document, window);
        const map = fakeMap();
        const row = document.createElement("div");
        row.className = "actionButtons";
        map.host.appendChild(row);
        hooks.controls({map, tiles: [{type: "orthophoto", meta: {task: {id: "abc", project: 7}}}]});
        const button = row.querySelector(".tweakui-ex-button");
        expect(button).not.toBeNull();
        button.click();
        const panelEl = map.host.querySelector(".tweakui-ex-panel");
        expect(panelEl.hidden).toBe(false);
        expect(button.getAttribute("aria-expanded")).toBe("true");
        expect(hooks.click({})).toBe(false);
        panelEl.querySelector('[data-kind="rectangle"]').click();
        expect(hooks.click({})).toBe(true);
    });

    test("a map without a raster layer gets no button", () => {
        const hooks = page({ortho_export: true});
        om.start(document, window);
        const map = fakeMap();
        const row = document.createElement("div");
        row.className = "actionButtons";
        map.host.appendChild(row);
        hooks.controls({map, tiles: [{type: "pointcloud"}]});
        expect(row.querySelector(".tweakui-ex-button")).toBeNull();
    });
});
