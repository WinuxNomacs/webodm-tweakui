const core = require("../core");
const ox = require("../ortho_export");

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };

const API = "/api/plugins/tweakui/export/7/abc";
const INFO = {name: "Field 7", width: 4935, height: 5198, resolution: 0.01, resolution_y: 0.01, rgb: true, crop: false,
    crs: {epsg: 32616, name: "WGS 84 / UTM zone 16N", wkt: null, units: "m"}, formats: [], bands: []};
const reply = (data, status = 200) => Promise.resolve({ok: status < 400, status, json: () => Promise.resolve(data)});

// A fake server: routes(method, url, body) answers each request; every call is kept
function server(routes) {
    const calls = [];
    const fetch = jest.fn((url, options) => {
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({url, method: options.method, body, options});
        return routes(options.method, url, body);
    });
    return {fetch, calls};
}

function defaultRoutes(overrides = {}) {
    return (method, url, body) => {
        if (overrides[method + " " + url]) return overrides[method + " " + url](body);
        if (method === "GET" && url === API) return reply(INFO);
        if (method === "POST" && url === API && body.dry_run) {
            const scale = body.scale || (body.resolution ? body.resolution / 0.01 : 1);
            return reply({width: Math.ceil(4935 / scale), height: Math.ceil(5198 / scale), resolution: 0.01 * scale,
                units: body.epsg === 2287 ? "ftUS" : "m", estimated_bytes: 3 * Math.ceil(4935 / scale) * Math.ceil(5198 / scale),
                filename: "Field-7-orthophoto.tif", turn: typeof body.turn === "number" ? body.turn : 0, rect_turn: null});
        }
        if (method === "POST" && url === API) return reply({celery_task_id: "job-1", filename: "Field-7-orthophoto-4cm.tif", deadline: 900});
        if (url.indexOf("/api/workers/cancel/") === 0) return reply({success: true});
        return reply({detail: "unexpected " + method + " " + url}, 500);
    };
}

// Timers the test runs by hand, and a clock it moves
function clock() {
    const queue = [];
    let t = 1000000;
    return {
        setTimeout: (fn, ms) => { queue.push({fn, at: t + ms}); return queue.length; },
        clearTimeout: id => { if (queue[id - 1]) queue[id - 1].fn = null; },
        now: () => t,
        async run(ms) {
            t += ms;
            for (const item of queue.splice(0)) {
                if (item.fn && item.at <= t) item.fn();
                else if (item.fn) queue.push(item);
            }
            await flush();
        }
    };
}

function open(routes, extra = {}) {
    const s = server(routes || defaultRoutes());
    const c = clock();
    const navigate = jest.fn();
    const dialog = ox.openDialog(document, window, {project: "7", task: "abc"},
        Object.assign({fetch: s.fetch, $: null, navigate, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now,
            requestAnimationFrame: fn => fn()}, extra));
    return {dialog, s, c, navigate, e: dialog.elements};
}

function menu(asset = "orthophoto.tif") {
    document.body.innerHTML = `<div class="asset-download-buttons btn-group"><ul class="dropdown-menu">
        <li><a href="/api/projects/7/tasks/abc/download/${asset}"><i class="far fa-image fa-fw"></i> Orthophoto</a></li>
        <li><a href="/api/projects/7/tasks/abc/download/orthophoto.mbtiles"><i class="far fa-image fa-fw"></i> Orthophoto (MBTiles)</a></li>
    </ul></div>`;
    return document.querySelector(".dropdown-menu");
}

beforeAll(() => { core.install(window); });
beforeEach(() => { window.localStorage.clear(); document.cookie = "csrftoken=tok9"; });
afterEach(() => { document.body.innerHTML = ""; });

describe("the menu entry", () => {
    test("comes right after Orthophoto, with its icon, and opens the dialog with the project and task from its link", () => {
        const list = menu();
        const opened = jest.fn();
        ox.addEntries(document, opened);
        const items = list.querySelectorAll("li");
        expect(items[1].className).toBe(ox.ENTRY);
        expect(items[1].textContent.trim()).toBe("Orthophoto (Advanced)");
        expect(items[1].querySelector("i").className).toBe("far fa-image fa-fw");
        items[1].querySelector("a").click();
        expect(opened).toHaveBeenCalledWith({project: "7", task: "abc"}, "orthophoto");
    });

    test("Surface Model and Terrain Model items get theirs, opening the dialog with that layer", () => {
        document.body.innerHTML = `<div class="asset-download-buttons"><ul class="dropdown-menu">
            <li><a href="/api/projects/7/tasks/abc/download/orthophoto.tif"><i class="far fa-image fa-fw"></i> Orthophoto</a></li>
            <li><a href="/api/projects/7/tasks/abc/download/dtm.tif"><i class="fa fa-chart-area"></i> Terrain Model</a></li>
            <li><a href="/api/projects/7/tasks/abc/download/dsm.tif"><i class="fa fa-chart-area"></i> Surface Model</a></li>
        </ul></div>`;
        const opened = jest.fn();
        ox.addEntries(document, opened);
        const labels = [...document.querySelectorAll(".dropdown-menu li")].map(li => li.textContent.trim());
        expect(labels).toEqual(["Orthophoto", "Orthophoto (Advanced)", "Terrain Model", "Terrain Model (Advanced)",
            "Surface Model", "Surface Model (Advanced)"]);
        document.querySelector('[data-layer="dsm"] a').click();
        expect(opened).toHaveBeenCalledWith({project: "7", task: "abc"}, "dsm");
        expect(document.querySelector('[data-layer="dtm"] i').className).toBe("fa fa-chart-area");
    });

    test("is added once, again after WebODM redraws the list without it, and not without an item it follows", () => {
        const list = menu();
        ox.addEntries(document, jest.fn());
        ox.addEntries(document, jest.fn());
        expect(list.querySelectorAll("." + ox.ENTRY).length).toBe(1);
        list.querySelector("." + ox.ENTRY).remove();
        ox.addEntries(document, jest.fn());
        expect(list.querySelectorAll("." + ox.ENTRY).length).toBe(1);
        const none = menu("textured_model.zip");
        ox.addEntries(document, jest.fn());
        expect(none.querySelector("." + ox.ENTRY)).toBeNull();
    });

    test("appears in a menu WebODM renders later (the map's popup, the 3D view)", async () => {
        window.TweakUI.settings = {ortho_export: true};
        document.body.innerHTML = "<div id=popup></div>";
        ox.start(document, window);
        const later = menu();
        document.body.appendChild(later.parentNode);
        await new Promise(r => setTimeout(r, 40));
        expect(document.querySelectorAll("." + ox.ENTRY).length).toBe(1);
        // Leaving the page stops watching it
        window.dispatchEvent(new Event("pagehide"));
    });

    test("isn't added while the setting is off", async () => {
        window.TweakUI.settings = {ortho_export: false};
        menu();
        ox.start(document, window);
        await new Promise(r => setTimeout(r, 40));
        expect(document.querySelector("." + ox.ENTRY)).toBeNull();
    });

    test("reads the ids from WebODM's link only", () => {
        expect(ox.idsOf("/api/projects/3/tasks/9d04-aa/download/orthophoto.tif")).toEqual({project: "3", task: "9d04-aa"});
        expect(ox.idsOf("/api/projects/3/tasks/9d04/download/dsm.tif")).toEqual({project: "3", task: "9d04"});
        expect(ox.idsOf("/api/projects/3/tasks/9d04/download/report.pdf")).toBeNull();
        expect(ox.idsOf(null)).toBeNull();
    });
});

describe("the size", () => {
    const native = {resolution: 0.01, width: 4935, height: 5198, units: "m"};

    test("a resolution is typed in cm below a metre, m above, feet as they are", () => {
        expect(ox.displayUnit("m", 0.01)).toEqual({unit: "cm/px", factor: 100});
        expect(ox.displayUnit("m", 1.5)).toEqual({unit: "m/px", factor: 1});
        expect(ox.displayUnit("ftUS", 0.03)).toEqual({unit: "US ft/px", factor: 1});
        expect(ox.displayUnit("ft", 0.03).unit).toBe("ft/px");
    });

    test("each way becomes a scale or a resolution, in the CRS chosen", () => {
        expect(ox.sizeParams({mode: "resolution", preset: 4, crs: "task"}, native)).toEqual({params: {scale: 4}});
        expect(ox.sizeParams({mode: "resolution", preset: null, value: "5", crs: "task"}, native)).toEqual({params: {resolution: 0.05}});
        expect(ox.sizeParams({mode: "percent", value: "25", crs: "3857"}, native)).toEqual({params: {epsg: 3857, scale: 4}});
        expect(ox.sizeParams({mode: "longest", value: "1299.5", crs: "custom", epsg: "2287"}, native)).toEqual({params: {epsg: 2287, scale: 4}});
    });

    test("what it can't send says why", () => {
        expect(ox.sizeParams({mode: "percent", value: "150", crs: "task"}, native).error).toBe("100% is full size, the most.");
        expect(ox.sizeParams({mode: "longest", value: "9000", crs: "task"}, native).error).toBe("Full size is 5198 px, the most.");
        expect(ox.sizeParams({mode: "resolution", value: "-1", crs: "task"}, native).error).toBe("Type a number more than 0.");
        expect(ox.sizeParams({mode: "percent", value: "50", crs: "custom", epsg: ""}, native).error).toBe("Type an EPSG code.");
    });

    test("sizes and numbers read plainly", () => {
        expect(ox.size(512)).toBe("512 bytes");
        expect(ox.size(4.6 * 1024 * 1024)).toBe("4.6 MB");
        expect(ox.round(4.000000001)).toBe("4");
        expect(ox.round(50.03312, 4)).toBe("50.03");
    });
});

describe("the dialog", () => {
    test("describes the orthophoto, starts at GeoTIFF (CAD) 4x in the task's CRS, and shows the size and name a moment after", async () => {
        const {dialog, s, c, e} = open();
        await flush();
        expect(e.subtitle.textContent).toBe("Field 7");
        expect(e.about.textContent).toBe("4935 x 5198 px at 1 cm/px, WGS 84 / UTM zone 16N (EPSG:32616).");
        expect(e.formatSelect.value).toBe("gtiff-cad");
        expect(e.crsSelect.options[0].textContent).toBe("The task's: WGS 84 / UTM zone 16N (EPSG:32616)");
        expect(e.valueBox.value).toBe("4");
        expect(e.unit.textContent).toBe("cm/px");
        expect(e.presetButtons[4].classList.contains("active")).toBe(true);
        expect([1, 2, 4, 8, 16].map(k => e.presetButtons[k].textContent)).toEqual(["Full", "\u22122x", "\u22124x", "\u22128x", "\u221216x"]);
        expect(e.backgroundRow.hidden).toBe(false);
        expect(s.calls.filter(x => x.body && x.body.dry_run).length).toBe(0);
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run);
        expect(dry.length).toBe(1);
        expect(dry[0].body).toEqual({dry_run: true, scale: 4, format: "gtiff-cad", background: "white"});
        expect(dry[0].options.headers["X-CSRFToken"]).toBe("tok9");
        expect(e.result.textContent).toBe("1234 x 1300 px, about 4.59 MB before compression: Field-7-orthophoto.tif");
        expect(dialog.modal.parentNode).toBe(document.body);
    });

    test("typing waits for the pause before asking, and only the last answer shows", async () => {
        const {s, c, e} = open();
        await flush();
        await c.run(ox.DRY_DELAY);
        e.valueBox.value = "2";
        e.valueBox.dispatchEvent(new Event("input"));
        e.valueBox.value = "20";
        e.valueBox.dispatchEvent(new Event("input"));
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run);
        expect(dry.length).toBe(2);
        expect(dry[1].body.resolution).toBeCloseTo(0.2);
        expect(e.presetButtons[4].classList.contains("active")).toBe(false);
        expect(e.result.textContent).toMatch(/^247 x 260 px/);
    });

    test("the engine's refusal shows in place of the size and Download waits", async () => {
        const {c, e} = open(defaultRoutes({
            ["POST " + API]: body => body.dry_run ? reply({detail: "That is over 4 GB, too large for a GeoTIFF (CAD)"}, 400) : reply({}, 500)
        }));
        await flush();
        await c.run(ox.DRY_DELAY);
        expect(e.result.textContent).toBe("That is over 4 GB, too large for a GeoTIFF (CAD)");
        expect(e.result.classList.contains("alert-warning")).toBe(true);
        expect(e.downloadButton.disabled).toBe(true);
    });

    test("another CRS asks its full size first, so the box and presets are in its units", async () => {
        const {s, c, e} = open();
        await flush();
        e.crsSelect.value = "custom";
        e.crsSelect.dispatchEvent(new Event("change"));
        expect(e.epsgBox.hidden).toBe(false);
        e.epsgBox.value = "2287";
        e.epsgBox.dispatchEvent(new Event("input"));
        await flush();
        const full = s.calls.filter(x => x.body && x.body.dry_run && x.body.epsg === 2287)[0];
        expect(full.body).toEqual({dry_run: true, format: "gtiff-raw", epsg: 2287, scale: 1});
        expect(e.unit.textContent).toBe("US ft/px");
        await c.run(ox.DRY_DELAY);
        expect(s.calls.filter(x => x.body && x.body.dry_run).pop().body).toEqual(
            {dry_run: true, epsg: 2287, scale: 4, format: "gtiff-cad", background: "white"});
    });

    test("JPEG hides the background, and the choices are remembered in this browser", async () => {
        let {e} = open();
        await flush();
        e.formatSelect.value = "jpg";
        e.formatSelect.dispatchEvent(new Event("change"));
        expect(e.backgroundRow.hidden).toBe(true);
        e.modeButtons.percent.click();
        expect(JSON.parse(window.localStorage.getItem(ox.STORE))).toMatchObject({format: "jpg", mode: "percent", value: "25", preset: null});
        document.body.innerHTML = "";
        ({e} = open());
        await flush();
        expect(e.formatSelect.value).toBe("jpg");
        expect(e.unit.textContent).toBe("%");
        expect(e.valueBox.value).toBe("25");
    });

    test("broken storage means the defaults, not an error", () => {
        const spy = jest.spyOn(window.localStorage.__proto__, "getItem").mockImplementation(() => { throw new Error("denied"); });
        expect(ox.load(window).format).toBe("gtiff-cad");
        spy.mockRestore();
        window.localStorage.setItem(ox.STORE, "{not json");
        expect(ox.load(window).preset).toBe(4);
    });

    test("an orthophoto without red, green and blue offers GeoTIFF (Raw) only", async () => {
        const {e} = open(defaultRoutes({["GET " + API]: () => reply(Object.assign({}, INFO, {rgb: false}))}));
        await flush();
        expect(e.formatSelect.value).toBe("gtiff-raw");
        expect([...e.formatSelect.options].filter(o => !o.disabled).map(o => o.value)).toEqual(["gtiff-raw"]);
    });

    test("a task it can't export says why, and offers no Download", async () => {
        const {e} = open(defaultRoutes({["GET " + API]: () => reply({detail: "This task has no orthophoto"}, 404)}));
        await flush();
        expect(e.error.hidden).toBe(false);
        expect(e.error.textContent).toBe("This task has no orthophoto");
        expect(e.downloadButton.hidden).toBe(true);
    });
});

describe("exporting", () => {
    async function started(routes) {
        const t = open(routes);
        await flush();
        await t.c.run(ox.DRY_DELAY);
        t.e.downloadButton.click();
        await flush();
        return t;
    }

    test("starts the job, shows its progress, then downloads through WebODM and closes", async () => {
        let checks = 0;
        const t = await started(defaultRoutes({
            "GET /api/workers/check/job-1": () => reply(++checks < 2 ? {ready: false, progress: 45} : {ready: true})
        }));
        expect(t.s.calls.filter(x => x.method === "POST" && x.url === API && !x.body.dry_run)[0].body).toEqual(
            {scale: 4, format: "gtiff-cad", background: "white"});
        expect(t.e.downloadButton.disabled).toBe(true);
        await t.c.run(ox.POLL);
        expect(t.e.downloadButton.textContent.trim()).toBe("Exporting… 45%");
        expect(t.e.downloadButton.querySelector("i").className).toBe("fa fa-circle-notch fa-spin");
        await t.c.run(ox.POLL);
        expect(t.navigate).toHaveBeenCalledWith("/api/workers/get/job-1?filename=Field-7-orthophoto-4cm.tif");
        expect(t.dialog.modal.parentNode).toBeNull();
    });

    test("nothing to change goes straight to WebODM's download", async () => {
        const t = await started(defaultRoutes({
            ["POST " + API]: body => body.dry_run ? reply({width: 1, height: 1, estimated_bytes: 3, filename: "x.tif"})
                : reply({url: "/api/projects/7/tasks/abc/download/orthophoto.tif", filename: "x.tif"})
        }));
        expect(t.navigate).toHaveBeenCalledWith("/api/projects/7/tasks/abc/download/orthophoto.tif");
    });

    test("the job's error shows in the dialog, which stays open to try again", async () => {
        const t = await started(defaultRoutes({
            "GET /api/workers/check/job-1": () => reply({ready: true, error: "The server ran out of disk space"})
        }));
        await t.c.run(ox.POLL);
        expect(t.e.error.textContent).toBe("The server ran out of disk space");
        expect(t.e.downloadButton.disabled).toBe(false);
        expect(t.e.downloadButton.textContent.trim()).toBe("Download");
        expect(t.e.downloadButton.querySelector("i").className).toBe("glyphicon glyphicon-download");
        expect(t.dialog.modal.parentNode).toBe(document.body);
    });

    test("failed checks are retried, then reported as lost touch, and the job cancelled", async () => {
        const t = await started(defaultRoutes({"GET /api/workers/check/job-1": () => Promise.reject(new TypeError("offline"))}));
        for (let i = 0; i < ox.RETRIES - 1; i++) await t.c.run(ox.POLL);
        expect(t.e.error.hidden).toBe(true);
        await t.c.run(ox.POLL);
        expect(t.e.error.textContent).toBe("Lost touch with the server. Try again.");
        expect(t.s.calls.some(x => x.url === "/api/workers/cancel/job-1")).toBe(true);
    });

    test("a check answered with an error (a restarting server) is tried again, not left hanging", async () => {
        let checks = 0;
        const t = await started(defaultRoutes({
            "GET /api/workers/check/job-1": () => ++checks < 3 ? reply({detail: "Bad gateway"}, 502) : reply({ready: true})
        }));
        await t.c.run(ox.POLL);
        await t.c.run(ox.POLL);
        expect(t.navigate).not.toHaveBeenCalled();
        await t.c.run(ox.POLL);
        expect(t.navigate).toHaveBeenCalledWith("/api/workers/get/job-1?filename=Field-7-orthophoto-4cm.tif");
    });

    test("closing while the export starts asks first, and Stop cancels the job once the server names it", async () => {
        let answer;
        const t = open(defaultRoutes({
            ["POST " + API]: body => body.dry_run ? defaultRoutes()("POST", API, body) : new Promise(r => { answer = r; })
        }));
        await flush();
        await t.c.run(ox.DRY_DELAY);
        t.e.downloadButton.click();
        await flush();
        t.e.cancelButton.click();
        expect(t.e.ask.hidden).toBe(false);
        t.e.stopButton.click();
        expect(t.dialog.modal.parentNode).toBeNull();
        answer({ok: true, status: 200, json: () => Promise.resolve({celery_task_id: "job-9", filename: "x.tif", deadline: 900})});
        await flush();
        await flush();
        expect(t.s.calls.some(x => x.url === "/api/workers/cancel/job-9")).toBe(true);
    });

    test("the turn can't be changed while an export starts or runs", async () => {
        const t = await started(defaultRoutes({"GET /api/workers/check/job-1": () => reply({ready: false})}));
        expect(t.e.turnBox.disabled).toBe(true);
        expect(t.e.northUp.disabled).toBe(true);
        expect(t.e.dial.getAttribute("tabindex")).toBe("-1");
        t.e.dial.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowRight", bubbles: true}));
        await t.c.run(ox.POLL);
        expect(t.dialog.turn()).toBe(0);
        expect(t.e.turnBox.disabled).toBe(true);
    });

    test("a refusal drops the size check on its way, so its answer doesn't enable Download again", async () => {
        const t = open();
        await flush();
        await t.c.run(ox.DRY_DELAY);
        t.e.valueBox.value = "8";
        t.e.valueBox.dispatchEvent(new Event("input"));
        t.e.orthoTick.checked = false;
        t.e.orthoTick.dispatchEvent(new Event("change"));
        await t.c.run(ox.DRY_DELAY);
        await flush();
        expect(t.e.result.textContent).toBe("Tick at least one layer.");
        expect(t.e.downloadButton.disabled).toBe(true);
    });

    test("a job past its deadline (a restarted worker lost it) is given up", async () => {
        const t = await started(defaultRoutes({"GET /api/workers/check/job-1": () => reply({ready: false})}));
        await t.c.run(ox.POLL);
        await t.c.run(900 * 1000);
        expect(t.e.error.textContent).toBe("The export didn't finish: the server may have restarted. Try again.");
    });

    test("closing during an export asks first; Keep Exporting goes on, Stop cancels the job and closes", async () => {
        const t = await started(defaultRoutes({"GET /api/workers/check/job-1": () => reply({ready: false, progress: 10})}));
        t.e.closeX.click();
        expect(t.e.ask.hidden).toBe(false);
        expect(t.e.actions.hidden).toBe(true);
        t.e.keepButton.click();
        expect(t.e.ask.hidden).toBe(true);
        expect(t.dialog.modal.parentNode).toBe(document.body);
        t.dialog.modal.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}));
        expect(t.e.ask.hidden).toBe(false);
        t.e.stopButton.click();
        await flush();
        const cancel = t.s.calls.filter(x => x.url === "/api/workers/cancel/job-1");
        expect(cancel.length).toBe(1);
        expect(cancel[0].options.headers["X-CSRFToken"]).toBe("tok9");
        expect(t.dialog.modal.parentNode).toBeNull();
    });

    test("leaving the page during an export cancels it, with keepalive", async () => {
        const t = await started(defaultRoutes({"GET /api/workers/check/job-1": () => reply({ready: false})}));
        window.dispatchEvent(new Event("pagehide"));
        const cancel = t.s.calls.filter(x => x.url === "/api/workers/cancel/job-1");
        expect(cancel.length).toBe(1);
        expect(cancel[0].options.keepalive).toBe(true);
    });

    test("closing without an export closes at once", async () => {
        const t = open();
        await flush();
        t.e.cancelButton.click();
        expect(t.dialog.modal.parentNode).toBeNull();
        expect(t.s.calls.some(x => x.url.indexOf("/api/workers/cancel/") === 0)).toBe(false);
    });

    test("the dialog is WebODM's Bootstrap modal when jQuery is there", async () => {
        const handlers = {};
        const modal = jest.fn();
        const $ = jest.fn(() => ({modal: (arg) => { modal(arg); if (arg === "hide") handlers["hidden.bs.modal"](); },
            on: (name, fn) => { handlers[name] = fn; }}));
        $.fn = {modal: true};
        const t = open(undefined, {$});
        expect(modal).toHaveBeenCalledWith({backdrop: "static", keyboard: false, show: true});
        await flush();
        t.e.cancelButton.click();
        expect(modal).toHaveBeenCalledWith("hide");
        expect(t.dialog.modal.parentNode).toBeNull();
    });
});

describe("the release review of 1.2.0", () => {
    test("a size check answering just after Download keeps it disabled, so a second click starts nothing", async () => {
        let answer;
        const routes = defaultRoutes({["POST " + API]: body => body.dry_run ? defaultRoutes()("POST", API, body) :
            new Promise(r => { answer = r; })});
        const {s, c, e} = open(routes);
        await flush();
        await c.run(ox.DRY_DELAY);
        e.presetButtons[8].click();
        e.downloadButton.click();
        await flush();
        await c.run(ox.DRY_DELAY);
        expect(e.downloadButton.disabled).toBe(true);
        e.downloadButton.click();
        await flush();
        const starts = s.calls.filter(x => x.method === "POST" && x.url === API && !x.body.dry_run);
        expect(starts.length).toBe(1);
        expect(starts[0].body.scale).toBe(8);
        answer({ok: true, status: 200, json: () => Promise.resolve({celery_task_id: "job-1", filename: "f.tif", deadline: 900})});
        await flush();
        expect(e.downloadButton.disabled).toBe(true);
        expect(e.downloadButton.textContent).toContain("Exporting");
    });

    test("names the layer it is reading while the dialog loads", () => {
        const s = server(() => new Promise(() => {}));
        ox.openDialog(document, window, {project: "7", task: "abc"}, {fetch: s.fetch, $: null}, {layers: ["dsm"]});
        expect(document.querySelector(".tweakui-export-loading").textContent.trim()).toBe("Reading the Surface Model…");
        document.body.innerHTML = "";
        ox.openDialog(document, window, {project: "7", task: "abc"}, {fetch: s.fetch, $: null});
        expect(document.querySelector(".tweakui-export-loading").textContent.trim()).toBe("Reading the orthophoto…");
    });
});

describe("an area and several tasks (the 2D map's Export control)", () => {
    const MANY = "/api/plugins/tweakui/export/7";
    const API2 = "/api/plugins/tweakui/export/7/def";
    const API3 = "/api/plugins/tweakui/export/7/far";
    const AREA = {type: "Polygon", coordinates: [[[-90, 30], [-89.99, 30], [-89.99, 29.99], [-90, 30]]]};
    const INFO2 = Object.assign({}, INFO, {name: "Field 8", resolution: 0.03, width: 1600, height: 1700});

    function routes(overrides = {}) {
        const base = defaultRoutes(overrides);
        return (method, url, body) => {
            if (overrides[method + " " + url]) return overrides[method + " " + url](body);
            if (method === "GET" && url === API2) return reply(INFO2);
            if (method === "GET" && url === API3) return reply(Object.assign({}, INFO, {name: "Far"}));
            if (method === "POST" && url === MANY && body.dry_run) {
                const scale = body.scale || 1;
                return reply({parts: body.tasks.filter(t => t !== "far").map((t, i) => ({task: t, width: Math.ceil(800 / scale) + i,
                    height: Math.ceil(600 / scale)})), missed: body.tasks.indexOf("far") >= 0 ?
                    [{task: "Far", reason: "The area is outside the orthophoto"}] : [],
                    filename: "Project-orthophoto-area-4cm.zip", estimated_bytes: 2900000, resolution: 0.01 * scale, units: "m",
                    crs: INFO.crs, format: body.format});
            }
            if (method === "POST" && url === MANY) return reply({celery_task_id: "job-9", filename: "Project-orthophoto-area-4cm.zip", deadline: 900});
            return base(method, url, body);
        };
    }

    function openMany(tasks, overrides) {
        const s = server(routes(overrides));
        const c = clock();
        const navigate = jest.fn();
        const dialog = ox.openDialog(document, window, {project: "7", task: "abc"},
            {fetch: s.fetch, $: null, navigate, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now},
            {area: AREA, areaLabel: "Rectangle, 1.2 ha", tasks: tasks || [
                {id: "abc", name: "", ticked: true}, {id: "def", name: "Field 8"}, {id: "far", name: "Far", outside: true}]});
        return {dialog, s, c, navigate, e: dialog.elements};
    }

    test("lists the tasks, the top one ticked, one the area misses greyed, each named and with its resolution", async () => {
        const {e} = openMany();
        await flush();
        expect(e.tasksRow.hidden).toBe(false);
        expect(e.taskBoxes.abc.box.checked).toBe(true);
        expect(e.taskBoxes.def.box.checked).toBe(false);
        expect(e.taskBoxes.far.box.disabled).toBe(true);
        expect(e.taskBoxes.far.note.textContent).toBe("outside the area");
        expect(e.taskBoxes.abc.name.textContent).toBe("Field 7");
        expect(e.taskBoxes.def.note.textContent).toBe("3 cm/px");
        expect(e.about.textContent).toBe("Rectangle, 1.2 ha. The orthophoto: 4935 x 5198 px at 1 cm/px, WGS 84 / UTM zone 16N (EPSG:32616).");
    });

    test("a rectangle with its size typed goes with the area on every request, and the size on the ground shows", async () => {
        const rect = {corner: [-89.999, 29.999], width: 150, height: -100};
        const s = server((method, url, body) => {
            if (method === "POST" && url === API && body.dry_run) {
                return reply({width: 3750, height: 2500, resolution: 0.04, units: "m", estimated_bytes: 28125000,
                    filename: "Field-7-orthophoto-area-4cm.tif", ground: [150, 100.004]});
            }
            return routes()(method, url, body);
        });
        const c = clock();
        const dialog = ox.openDialog(document, window, {project: "7", task: "abc"},
            {fetch: s.fetch, $: null, navigate: jest.fn(), setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now},
            {area: AREA, rect, areaLabel: "Rectangle, 150.00 x 100.00 m, 1.5 ha", tasks: [{id: "abc", name: "", ticked: true}]});
        await flush();
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run);
        expect(dry.length).toBeGreaterThan(0);
        dry.forEach(x => expect(x.body.rect).toEqual(rect));
        expect(dialog.elements.result.textContent).toBe("3750 x 2500 px, 150 x 100 m, about 26.8 MB before compression: " +
            "Field-7-orthophoto-area-4cm.tif");
    });

    test("one task ticked: its own export, with the area, the full size asked of the area first", async () => {
        const {s, c, e} = openMany();
        await flush();
        const full = s.calls.filter(x => x.body && x.body.dry_run)[0];
        expect(full.url).toBe(API);
        expect(full.body).toEqual({dry_run: true, format: "gtiff-raw", scale: 1, area: AREA});
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run).pop();
        expect(dry.url).toBe(API);
        expect(dry.body).toEqual({dry_run: true, scale: 4, format: "gtiff-cad", background: "white", area: AREA});
        e.downloadButton.click();
        await flush();
        const go = s.calls.filter(x => x.method === "POST" && !x.body.dry_run).pop();
        expect(go.url).toBe(API);
        expect(go.body.area).toEqual(AREA);
        expect(go.body.tasks).toBeUndefined();
    });

    test("several ticked: one export of them all, each task's size, the zip and those left out", async () => {
        const {s, c, e, navigate} = openMany([{id: "abc", ticked: true}, {id: "def"}, {id: "far"}]);
        await flush();
        e.taskBoxes.def.box.checked = true;
        e.taskBoxes.def.box.dispatchEvent(new Event("change"));
        e.taskBoxes.far.box.checked = true;
        e.taskBoxes.far.box.dispatchEvent(new Event("change"));
        await flush();
        expect(e.subtitle.textContent).toBe("3 tasks");
        expect(e.crsSelect.options[0].textContent).toBe("The first task's: WGS 84 / UTM zone 16N (EPSG:32616)");
        expect(e.about.textContent).toContain("The first task's orthophoto: 4935 x 5198 px");
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run).pop();
        expect(dry.url).toBe(MANY);
        expect(dry.body.tasks).toEqual(["abc", "def", "far"]);
        expect(dry.body.area).toEqual(AREA);
        expect(e.result.textContent).toBe("Field 7: 200 x 150 px\nField 8: 201 x 150 px\n" +
            "About 2.77 MB before compression: Project-orthophoto-area-4cm.zip\n" +
            "Not exported: Far (the area is outside the orthophoto)");
        e.downloadButton.click();
        await flush();
        const go = s.calls.filter(x => x.method === "POST" && !x.body.dry_run).pop();
        expect(go.url).toBe(MANY);
        expect(go.body).toEqual({scale: 4, format: "gtiff-cad", background: "white", area: AREA, tasks: ["abc", "def", "far"]});
        Object.values(e.taskBoxes).forEach(t => expect(t.box.disabled).toBe(true));
        await t_ready(s, c);
        expect(navigate).toHaveBeenCalledWith("/api/workers/get/job-9?filename=Project-orthophoto-area-4cm.zip");
    });

    async function t_ready(s, c) {
        s.fetch.mockImplementation(url => url.indexOf("/api/workers/check/") === 0 ?
            reply({ready: true}) : reply({}));
        await c.run(ox.POLL);
    }

    test("no task ticked says so and offers no Download", async () => {
        const {e} = openMany();
        await flush();
        e.taskBoxes.abc.box.checked = false;
        e.taskBoxes.abc.box.dispatchEvent(new Event("change"));
        expect(e.result.textContent).toBe("Tick at least one task.");
        expect(e.downloadButton.disabled).toBe(true);
    });

    test("a ticked task without red, green and blue keeps the formats to GeoTIFF (Raw), and names it", async () => {
        const {e} = openMany([{id: "abc", ticked: true}, {id: "def"}],
            {"GET /api/plugins/tweakui/export/7/def": () => reply(Object.assign({}, INFO2, {rgb: false}))});
        await flush();
        expect(e.rgbHint.hidden).toBe(true);
        e.taskBoxes.def.box.checked = true;
        e.taskBoxes.def.box.dispatchEvent(new Event("change"));
        expect(e.formatSelect.value).toBe("gtiff-raw");
        expect(e.rgbHint.textContent).toBe("Field 8 has no red, green and blue bands: only GeoTIFF (Raw) can take them all.");
        e.taskBoxes.def.box.checked = false;
        e.taskBoxes.def.box.dispatchEvent(new Event("change"));
        expect(e.rgbHint.hidden).toBe(true);
        expect([...e.formatSelect.options].every(o => !o.disabled)).toBe(true);
    });

    test("a task that can't be read is unticked with its reason; the others go on", async () => {
        const {e} = openMany([{id: "abc", ticked: true}, {id: "def"}],
            {"GET /api/plugins/tweakui/export/7/abc": () => reply({detail: "This task has no orthophoto"}, 404)});
        await flush();
        expect(e.taskBoxes.abc.box.checked).toBe(false);
        expect(e.taskBoxes.abc.box.disabled).toBe(true);
        expect(e.taskBoxes.abc.note.textContent).toBe("This task has no orthophoto");
        expect(e.error.hidden).toBe(true);
        expect(e.result.textContent).toBe("Tick at least one task.");
    });

    test("a single listed task shows no Tasks list", async () => {
        const {e} = openMany([{id: "abc", ticked: true}]);
        await flush();
        expect(e.tasksRow.hidden).toBe(true);
    });
});

describe("layers: the Surface Model, Terrain Model and Plant Health", () => {
    const MANY = "/api/plugins/tweakui/export/7";
    const DSM_META = "/api/projects/7/tasks/abc/dsm/metadata";
    const LAYERS = [
        {id: "orthophoto", name: "Orthophoto", formats: ["gtiff-raw", "gtiff-cad", "jpg", "png", "kmz"]},
        {id: "dsm", name: "Surface Model", width: 988, height: 1040, resolution: 0.05, formats: ["gtiff-raw", "asc", "xyz", "gtiff-cad", "jpg", "png", "kmz"],
            color_maps: [{id: "viridis", label: "Viridis"}, {id: "jet", label: "Jet"}], defaults: {color_map: "viridis", hillshade: 6}},
        {id: "plant", name: "Plant Health", formats: ["gtiff-raw", "gtiff-cad", "jpg", "png", "kmz"],
            formulas: [{id: "VARI"}, {id: "GLI"}], color_maps: [{id: "rdylgn", label: "RdYlGn"}, {id: "magma", label: "Magma"}],
            defaults: {formula: "VARI", bands: "auto", color_map: "rdylgn"}}
    ];

    function routes(overrides = {}) {
        const base = defaultRoutes(overrides);
        return (method, url, body) => {
            if (overrides[method + " " + url]) return overrides[method + " " + url](body);
            if (method === "GET" && url === API) return reply(Object.assign({}, INFO, {layers: LAYERS}));
            if (method === "GET" && url === DSM_META) return reply({statistics: {1: {percentiles: [210.5, 218.25]}}});
            if (method === "GET" && url.indexOf("/api/projects/7/tasks/abc/orthophoto/metadata?") === 0) {
                return reply({statistics: {1: {percentiles: url.indexOf("formula=GLI") > 0 ? [-0.2, 0.3] : [-0.1, 0.4]}}});
            }
            if (method === "POST" && url === MANY && body.dry_run) {
                return reply({parts: body.layers.map(l => ({task: "abc", layer: l.layer, width: l.layer === "dsm" ? 200 : 1000,
                    height: 100, z_units: l.layer === "dsm" ? "m" : null})), missed: [], filename: "Field-7-export-4cm.zip",
                    estimated_bytes: 5000, resolution: 0.01, units: "m", crs: INFO.crs, format: "gtiff-raw"});
            }
            if (method === "POST" && url === API && body.dry_run && body.layer) {
                return reply({width: 99, height: 104, resolution: 0.05, units: "m", estimated_bytes: 41184,
                    filename: "Field-7-dsm.tif", z_units: body.layer === "dsm" ? "ftUS" : null});
            }
            return base(method, url, body);
        };
    }

    function openLayers(options = {}, overrides) {
        const s = server(routes(overrides));
        const c = clock();
        const dialog = ox.openDialog(document, window, {project: "7", task: "abc"},
            {fetch: s.fetch, $: null, navigate: jest.fn(), setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now}, options);
        return {dialog, s, c, e: dialog.elements, layers: dialog.layers};
    }

    const tick = (box, on = true) => { box.checked = on; box.dispatchEvent(new Event("change")); };
    const choose = (sel, value) => { sel.value = value; sel.dispatchEvent(new Event("change")); };

    test("the format row becomes Layers: the orthophoto ticked, the others listed unticked", async () => {
        const {e, layers} = openLayers();
        await flush();
        expect(e.formatRow.querySelector(".control-label").textContent).toBe("Layers:");
        expect(e.orthoHead.hidden).toBe(false);
        expect(e.orthoTick.checked).toBe(true);
        expect(Object.keys(layers)).toEqual(["orthophoto", "dsm", "plant"]);
        expect(layers.dsm.box.checked).toBe(false);
        expect(layers.dsm.select.hidden).toBe(true);
        expect([...layers.dsm.select.options].map(o => o.textContent)).toEqual(["GeoTIFF (Elevation)", "ESRI ASCII Grid",
            "XYZ Points", "GeoTIFF (CAD)", "JPEG + World File", "PNG + World File", "KMZ"]);
    });

    test("ticking the Surface Model makes one export of both layers, each with its own format", async () => {
        const {s, c, e, layers} = openLayers();
        await flush();
        tick(layers.dsm.box);
        await flush();
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run).pop();
        expect(dry.url).toBe(MANY);
        expect(dry.body.tasks).toEqual(["abc"]);
        expect(dry.body.layers).toEqual([{layer: "orthophoto", format: "gtiff-cad"},
            {layer: "dsm", format: "gtiff-raw", color_map: "viridis", hillshade: 6}]);
        expect(e.result.textContent).toBe("Field 7, Orthophoto: 1000 x 100 px\nField 7, Surface Model: 200 x 100 px\n" +
            "About 4.88 KB before compression: Field-7-export-4cm.zip\nElevations in metres.");
    });

    test("opened for the Surface Model alone, it is that layer's own export, painted with WebODM's range", async () => {
        const {s, c, layers} = openLayers({layers: ["dsm"]});
        await flush();
        expect(layers.orthophoto.ticked).toBe(false);
        choose(layers.dsm.select, "png");
        await flush();
        expect(layers.dsm.cmapSelect.hidden).toBe(false);
        expect(layers.dsm.hillSelect.value).toBe("6");
        expect(s.calls.filter(x => x.url === DSM_META).length).toBe(1);
        choose(layers.dsm.hillSelect, "18");
        await flush();
        await c.run(ox.DRY_DELAY);
        const dry = s.calls.filter(x => x.body && x.body.dry_run).pop();
        expect(dry.url).toBe(API);
        expect(dry.body).toEqual({dry_run: true, layer: "dsm", format: "png", color_map: "viridis", hillshade: 18,
            rescale: [210.5, 218.25], scale: 4, background: "white"});
    });

    test("the map's colours are used as they are, without asking WebODM", async () => {
        const {s, c, layers} = openLayers({layers: ["dsm"], paints: {dsm: {color_map: "jet", hillshade: 0, rescale: "200,220"}}});
        await flush();
        choose(layers.dsm.select, "jpg");
        await flush();
        await c.run(ox.DRY_DELAY);
        expect(s.calls.filter(x => x.url === DSM_META).length).toBe(0);
        const dry = s.calls.filter(x => x.body && x.body.dry_run).pop();
        expect(dry.body).toMatchObject({color_map: "jet", hillshade: 0, rescale: [200, 220]});
        expect(layers.dsm.cmapSelect.value).toBe("jet");
    });

    test("Plant Health's formula is chosen; another formula asks its own range", async () => {
        const {s, c, layers} = openLayers({layers: ["plant"]});
        await flush();
        expect([...layers.plant.formulaSelect.options].map(o => o.value)).toEqual(["VARI", "GLI"]);
        // Painted by default: its range asked at once
        expect(layers.plant.format).toBe("gtiff-cad");
        await flush();
        expect(layers.plant.rescale).toEqual([-0.1, 0.4]);
        choose(layers.plant.formulaSelect, "GLI");
        await flush();
        await c.run(ox.DRY_DELAY);
        expect(layers.plant.rescale).toEqual([-0.2, 0.3]);
        const dry = s.calls.filter(x => x.body && x.body.dry_run).pop();
        expect(dry.body).toMatchObject({layer: "plant", formula: "GLI", bands: "auto", color_map: "rdylgn"});
    });

    test("no layer ticked says so; a layer's format is remembered", async () => {
        const {e, layers} = openLayers();
        await flush();
        tick(e.orthoTick, false);
        expect(e.result.textContent).toBe("Tick at least one layer.");
        expect(e.downloadButton.disabled).toBe(true);
        tick(layers.dsm.box);
        choose(layers.dsm.select, "asc");
        expect(JSON.parse(window.localStorage.getItem(ox.STORE)).layer_formats).toEqual({dsm: "asc"});
    });

    test("an elevation model's unit shows with its size", async () => {
        const {c, e, layers} = openLayers({layers: ["dsm"]});
        await flush();
        expect(layers.dsm.ticked).toBe(true);
        await c.run(ox.DRY_DELAY);
        expect(e.result.textContent).toBe("99 x 104 px, about 40.2 KB before compression: Field-7-dsm.tif\nElevations in US survey feet.");
    });

    test("the dialog's first line describes the first ticked layer", async () => {
        const {e, layers} = openLayers({layers: ["dsm"]});
        await flush();
        expect(e.about.textContent).toBe("The Surface Model: 988 x 1040 px at 5 cm/px, WGS 84 / UTM zone 16N (EPSG:32616).");
        tick(e.orthoTick);
        expect(e.about.textContent).toBe("4935 x 5198 px at 1 cm/px, WGS 84 / UTM zone 16N (EPSG:32616).");
        tick(layers.dsm.box, false);
        tick(e.orthoTick, false);
        expect(e.about.textContent).toBe("4935 x 5198 px at 1 cm/px, WGS 84 / UTM zone 16N (EPSG:32616).");
        tick(layers.dsm.box);
        expect(e.about.textContent).toBe("The Surface Model: 988 x 1040 px at 5 cm/px, WGS 84 / UTM zone 16N (EPSG:32616).");
    });

    test("with several layers ticked, the dial's reason names the layer that can't be turned", async () => {
        const {e, layers} = openLayers();
        await flush();
        tick(layers.dsm.box);
        choose(layers.dsm.select, "asc");
        expect(e.turnText.textContent).toBe("Surface Model: An ASCII Grid can't be turned: export it north up or as GeoTIFF");
        expect(e.turnBox.disabled).toBe(true);
        choose(layers.dsm.select, "gtiff-raw");
        expect(e.turnText.textContent).toBe("North up.");
    });

    test("a layer asked for that the task hasn't falls back to the orthophoto", async () => {
        const {e, layers} = openLayers({layers: ["dtm"]});
        await flush();
        expect(layers.dtm).toBeUndefined();
        expect(e.orthoTick.checked).toBe(true);
    });
});

describe("the turn: the dial, the preview and the North Arrow", () => {
    const pointer = (target, type, x, y) => {
        const ev = new Event(type, {bubbles: true});
        Object.assign(ev, {clientX: x, clientY: y, pointerId: 1});
        target.dispatchEvent(ev);
    };
    const key = (target, k, shift = false) => target.dispatchEvent(new KeyboardEvent("keydown", {key: k, shiftKey: shift, bubbles: true}));
    const type = (box, text) => { box.value = text; box.dispatchEvent(new Event("input")); };
    const lastDry = s => s.calls.filter(x => x.body && x.body.dry_run).pop();
    let made, revoked;

    beforeEach(() => {
        made = [];
        revoked = [];
        window.URL.createObjectURL = jest.fn(blob => { made.push(blob); return "blob:preview-" + made.length; });
        window.URL.revokeObjectURL = jest.fn(url => revoked.push(url));
    });
    afterEach(() => {
        delete window.URL.createObjectURL;
        delete window.URL.revokeObjectURL;
    });

    // The default server, answering previews with a PNG (or what preview(body) gives)
    function withPreview(preview) {
        return defaultRoutes({
            ["POST " + API]: body => {
                if (body.preview) return preview ? preview(body) : Promise.resolve({status: 200, ok: true, blob: () => Promise.resolve(new Blob(["png"]))});
                return defaultRoutes()("POST", API, body);
            }
        });
    }

    async function ready(routes) {
        const o = open(routes || withPreview());
        await flush();
        await o.c.run(ox.DRY_DELAY);
        o.e.dial.getBoundingClientRect = () => ({left: 0, top: 0, width: 72, height: 72});
        return o;
    }

    test("a typed turn is degrees from -180 to 180, a decimal comma too; the sentence says where north lands", () => {
        expect(ox.parseTurn("30")).toBe(30);
        expect(ox.parseTurn(" -12,5 ")).toBe(-12.5);
        expect(ox.parseTurn("180")).toBe(180);
        [" ", "", "x", "181", "-180.5", "1e2", "--3"].forEach(t => expect(ox.parseTurn(t)).toBeNull());
        expect([190, -190, 180, -180, 360, 0, -0].map(ox.wrapTurn)).toEqual([-170, 170, 180, -180, 0, 0, 0]);
        expect(ox.turnSentence(0)).toBe("North up.");
        expect(ox.turnSentence(30)).toBe("Up points 30° east of north: north is 30° to the left of up. Measured from the CRS's grid north.");
        expect(ox.turnSentence(-90)).toBe("Up points 90° west of north: north is 90° to the right of up. Measured from the CRS's grid north.");
        expect(ox.turnSentence(180)).toBe("Up points south: north is straight down. Measured from the CRS's grid north.");
    });

    // A point on the dial (72 px, its middle at 36, 36) at an angle clockwise from up, 30 px out
    const at = deg => [36 + 30 * Math.sin(deg * Math.PI / 180), 36 - 30 * Math.cos(deg * Math.PI / 180)];

    test("dragging the card turns it 0.9° for each degree the pointer goes round, the size checked once let go", async () => {
        const {dialog, s, c, e} = await ready();
        expect(e.turnText.textContent).toBe("North up.");
        expect(e.dial.getAttribute("role")).toBe("slider");
        expect(ox.DIAL_GAIN).toBe(0.9);
        const dries = () => s.calls.filter(x => x.body && x.body.dry_run).length;
        const before = dries();
        // Grabbed at the top and taken round to the left: 90° anticlockwise turns the card 81°, north to the left
        pointer(e.dial, "pointerdown", ...at(0));
        expect(dialog.turn()).toBe(0);
        pointer(e.dial, "pointermove", ...at(-45));
        pointer(e.dial, "pointermove", ...at(-90));
        expect(dialog.turn()).toBe(81);
        expect(e.card.getAttribute("transform")).toBe("rotate(-81)");
        expect(e.turnBox.value).toBe("81");
        expect(e.dial.getAttribute("aria-valuenow")).toBe("81");
        expect(e.turnText.textContent).toMatch(/^Up points 81° east of north/);
        expect(e.result.textContent).toBe("…");
        await c.run(ox.DRY_DELAY);
        expect(dries()).toBe(before);
        pointer(e.dial, "pointerup", ...at(-90));
        await c.run(ox.DRY_DELAY);
        expect(dries()).toBe(before + 1);
        expect(lastDry(s).body.turn).toBe(81);
        expect(e.result.textContent).toBe("1234 x 1300 px, turned 81°, about 4.59 MB before compression: Field-7-orthophoto.tif");
        // Grabbed anywhere, it carries on from where it is: no jump to the pointer; round past south it wraps
        pointer(e.dial, "pointerdown", ...at(170));
        expect(dialog.turn()).toBe(81);
        pointer(e.dial, "pointermove", ...at(90));
        expect(dialog.turn()).toBe(153);
        pointer(e.dial, "pointermove", ...at(0));
        expect(dialog.turn()).toBe(-126);
        pointer(e.dial, "pointermove", ...at(-90));
        expect(dialog.turn()).toBe(-45);
        pointer(e.dial, "pointerup", 0, 0);
        // A move without the button down does nothing
        pointer(e.dial, "pointermove", ...at(90));
        expect(dialog.turn()).toBe(-45);
    });

    test("the middle of the dial is ignored, a click alone changes nothing, and the preview turns with a drag", async () => {
        const {dialog, s, c, e} = await ready();
        await flush();
        Object.defineProperty(e.previewImg, "naturalWidth", {value: 200});
        Object.defineProperty(e.previewImg, "naturalHeight", {value: 100});
        const before = s.calls.length;
        pointer(e.dial, "pointerdown", ...at(0));
        pointer(e.dial, "pointerup", ...at(0));
        await c.run(ox.DRY_DELAY);
        expect(s.calls.length).toBe(before);
        // Through the middle (within 12% of its width): those moves don't count
        pointer(e.dial, "pointerdown", ...at(0));
        pointer(e.dial, "pointermove", 36, 36 + 4);
        pointer(e.dial, "pointermove", 36 + 1, 36 - 2);
        expect(dialog.turn()).toBe(0);
        pointer(e.dial, "pointermove", ...at(100));
        pointer(e.dial, "pointermove", ...at(110));
        expect(dialog.turn()).toBe(-9);
        // The preview, made north up, turned 9° clockwise with the card and shrunk to fit its box
        const fit = Math.min(200 / (200 * Math.cos(Math.PI / 20) + 100 * Math.sin(Math.PI / 20)),
            100 / (200 * Math.sin(Math.PI / 20) + 100 * Math.cos(Math.PI / 20)));
        expect(e.previewImg.style.transform).toBe("rotate(9deg) scale(" + Math.round(fit * 1e4) / 1e4 + ")");
        pointer(e.dial, "pointerup", ...at(110));
        await c.run(ox.DRY_DELAY);
        await flush();
        // The new preview, made at -9°: straight again
        expect(e.previewImg.style.transform).toBe("");
    });

    test("keys turn it a degree, 15 with Shift, Home and North Up back to north; the box takes decimals", async () => {
        const {dialog, s, c, e} = await ready();
        key(e.dial, "ArrowRight");
        expect(dialog.turn()).toBe(1);
        key(e.dial, "ArrowLeft", true);
        expect(dialog.turn()).toBe(-14);
        key(e.dial, "PageUp");
        expect(dialog.turn()).toBe(1);
        key(e.dial, "Home");
        expect(dialog.turn()).toBe(0);
        type(e.turnBox, "12,5");
        expect(dialog.turn()).toBe(12.5);
        expect(e.turnBox.value).toBe("12,5");
        type(e.turnBox, "200");
        expect(e.turnBox.parentNode.classList.contains("has-error")).toBe(true);
        expect(dialog.turn()).toBe(12.5);
        e.turnBox.dispatchEvent(new Event("change"));
        expect(e.turnBox.value).toBe("12.5");
        await c.run(ox.DRY_DELAY);
        expect(lastDry(s).body.turn).toBe(12.5);
        e.northUp.click();
        await c.run(ox.DRY_DELAY);
        expect(dialog.turn()).toBe(0);
        expect(lastDry(s).body).not.toHaveProperty("turn");
    });

    test("a format or CRS that can't be turned greys the dial with the reason, keeping the turn for later", async () => {
        const {dialog, s, c, e} = await ready();
        type(e.turnBox, "30");
        e.formatSelect.value = "kmz";
        e.formatSelect.dispatchEvent(new Event("change"));
        expect(e.turnText.textContent).toBe("A KMZ can't be turned: export it north up or as GeoTIFF");
        expect(e.dial.getAttribute("aria-disabled")).toBe("true");
        expect(e.turnBox.disabled).toBe(true);
        key(e.dial, "ArrowRight");
        pointer(e.dial, "pointerdown", 0, 36);
        expect(dialog.turn()).toBe(30);
        await c.run(ox.DRY_DELAY);
        expect(lastDry(s).body).not.toHaveProperty("turn");
        e.formatSelect.value = "png";
        e.formatSelect.dispatchEvent(new Event("change"));
        await c.run(ox.DRY_DELAY);
        expect(e.turnBox.disabled).toBe(false);
        expect(lastDry(s).body.turn).toBe(30);
        e.crsSelect.value = "4326";
        e.crsSelect.dispatchEvent(new Event("change"));
        expect(e.turnText.textContent).toBe("A map in latitude and longitude can't be turned: choose a CRS in metres or feet");
    });

    describe("a rectangle turned on the map", () => {
        const RECT = {corner: [-89.999, 29.999], width: 40, height: -30, angle: 30};
        const AREA = {type: "Polygon", coordinates: [[[-90, 30], [-89.99, 30], [-89.99, 29.99], [-90, 30]]]};
        // The server: the rectangle's turn in the grid (another in EPSG:2287), the export's the one asked or with none
        // asked the rectangle's (north up for KMZ)
        function rectServer() {
            return server((method, url, body) => {
                if (method === "POST" && url === API && (body.dry_run || body.preview)) {
                    const rectTurn = body.rect.angle === 0 ? 0 : body.epsg === 2287 ? -29.5 : -30.73;
                    const turn = typeof body.turn === "number" ? body.turn : body.format === "kmz" ? 0 : rectTurn;
                    if (body.preview) return Promise.resolve({status: 200, ok: true, blob: () => Promise.resolve(new Blob(["png"]))});
                    return reply({width: 1000, height: 750, resolution: 0.04, units: "m", estimated_bytes: 2250000,
                        filename: "Field-7-orthophoto-area-4cm.zip", ground: [40, 30], turn, rect_turn: rectTurn});
                }
                return defaultRoutes()(method, url, body);
            });
        }
        async function openRect(rect = RECT) {
            const s = rectServer(), c = clock();
            const dialog = ox.openDialog(document, window, {project: "7", task: "abc"},
                {fetch: s.fetch, $: null, navigate: jest.fn(), setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now,
                    requestAnimationFrame: fn => fn()},
                {area: AREA, rect, areaLabel: "Rectangle, 40.00 x 30.00 m", tasks: [{id: "abc", name: "", ticked: true}]});
            await flush();
            await c.run(ox.DRY_DELAY);
            await flush();
            dialog.elements.dial.getBoundingClientRect = () => ({left: 0, top: 0, width: 72, height: 72});
            return {dialog, s, c, e: dialog.elements};
        }

        test("the dial follows the rectangle's turn, sending none, and says it is set by the rectangle", async () => {
            const {dialog, s, e} = await openRect();
            expect(lastDry(s).body.rect).toEqual(RECT);
            expect(lastDry(s).body).not.toHaveProperty("turn");
            expect(s.calls.filter(x => x.body && x.body.preview).pop().body).not.toHaveProperty("turn");
            expect(dialog.turn()).toBe(-30.73);
            expect(e.turnBox.value).toBe("-30.73");
            expect(e.card.getAttribute("transform")).toBe("rotate(30.73)");
            expect(e.turnText.textContent).toBe("Up points 30.73° west of north: north is 30.73° to the right of up. " +
                "Measured from the CRS's grid north. Set by the rectangle.");
            expect(e.result.textContent).toBe("1000 x 750 px, 40 x 30 m, turned -30.73°, about 2.15 MB before compression: " +
                "Field-7-orthophoto-area-4cm.zip");
        });

        test("another CRS while following takes the rectangle's turn there", async () => {
            const {dialog, c, e} = await openRect();
            e.crsSelect.value = "custom";
            e.crsSelect.dispatchEvent(new Event("change"));
            e.epsgBox.value = "2287";
            e.epsgBox.dispatchEvent(new Event("input"));
            await flush();
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(dialog.turn()).toBe(-29.5);
        });

        test("turned by quarter turns from the rectangle it stays exact; other angles say it is cut from a box", async () => {
            const {dialog, s, c, e} = await openRect();
            // Shift+Right six times: whole degrees, the last snapped onto the rectangle's quarter turn
            for (let i = 0; i < 6; i++) key(e.dial, "ArrowRight", true);
            expect(dialog.turn()).toBeCloseTo(59.27, 9);
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(lastDry(s).body.turn).toBeCloseTo(59.27, 9);
            expect(e.turnText.textContent).not.toMatch(/rectangle/);
            key(e.dial, "ArrowRight");
            expect(dialog.turn()).toBe(60);
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(e.turnText.textContent).toMatch(/ The rectangle is cut from the box around it: turn by quarter turns from its own -30.73° to keep it exactly its size\.$/);
            // North Up: sent as 0, not left to the rectangle
            e.northUp.click();
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(lastDry(s).body.turn).toBe(0);
            expect(e.turnText.textContent).toMatch(/^North up\. The rectangle is cut/);
            // Dragged to -31 (whole degrees: 34.4° round at 0.9), within half a degree of its turn: the dial snaps onto it
            pointer(e.dial, "pointerdown", 36, 6);
            pointer(e.dial, "pointermove", 36 + 30 * Math.sin(34.4 * Math.PI / 180), 36 - 30 * Math.cos(34.4 * Math.PI / 180));
            pointer(e.dial, "pointerup", 0, 0);
            expect(dialog.turn()).toBe(-30.73);
        });

        test("where it can't be turned the rectangle goes north up with no turn sent, and follows again after", async () => {
            const {dialog, s, c, e} = await openRect();
            e.formatSelect.value = "kmz";
            e.formatSelect.dispatchEvent(new Event("change"));
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(lastDry(s).body).not.toHaveProperty("turn");
            expect(e.turnText.textContent).toBe("A KMZ can't be turned: export it north up or as GeoTIFF");
            expect(dialog.turn()).toBe(-30.73);
            e.formatSelect.value = "png";
            e.formatSelect.dispatchEvent(new Event("change"));
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(lastDry(s).body).not.toHaveProperty("turn");
            expect(e.turnText.textContent).toMatch(/Set by the rectangle\.$/);
        });

        test("an unturned rectangle turned in the dialog says North Up or quarter turns keep it exact", async () => {
            const {s, c, e} = await openRect(Object.assign({}, RECT, {angle: 0}));
            expect(e.turnText.textContent).toBe("North up.");
            type(e.turnBox, "30");
            await c.run(ox.DRY_DELAY);
            await flush();
            expect(lastDry(s).body.turn).toBe(30);
            expect(e.turnText.textContent).toMatch(/\. The rectangle is cut from the box around it: North Up or quarter turns keep it exactly its size\.$/);
        });

        test("quarter turns apart: whole quarter turns within a hundredth of a degree", () => {
            expect(ox.quartersApart(59.27, -30.73)).toBe(true);
            expect(ox.quartersApart(-120.735, -30.73)).toBe(true);
            expect(ox.quartersApart(0, -30.73)).toBe(false);
            expect(ox.quartersApart(180, 0)).toBe(true);
        });
    });

    test("the North Arrow shows for images only, goes in the request and is remembered; the turn is not", async () => {
        let {s, c, e} = await ready();
        expect(e.arrowLabel.hidden).toBe(false);
        e.arrowBox.checked = true;
        e.arrowBox.dispatchEvent(new Event("change"));
        type(e.turnBox, "45");
        await c.run(ox.DRY_DELAY);
        expect(lastDry(s).body).toMatchObject({north_arrow: true, turn: 45});
        e.formatSelect.value = "gtiff-raw";
        e.formatSelect.dispatchEvent(new Event("change"));
        expect(e.arrowLabel.hidden).toBe(true);
        expect(JSON.parse(window.localStorage.getItem(ox.STORE))).toMatchObject({north_arrow: true});
        expect(JSON.parse(window.localStorage.getItem(ox.STORE))).not.toHaveProperty("turn");
        document.body.innerHTML = "";
        ({e} = await ready());
        expect(e.arrowBox.checked).toBe(true);
        expect(e.turnBox.value).toBe("0");
    });

    test("the preview follows each size check, the old picture freed; none says so", async () => {
        let answer = () => Promise.resolve({status: 200, ok: true, blob: () => Promise.resolve(new Blob(["png"]))});
        const {dialog, s, c, e} = await ready(withPreview(body => answer(body)));
        const previews = () => s.calls.filter(x => x.body && x.body.preview);
        expect(previews().length).toBe(1);
        expect(previews()[0].body).toEqual({preview: true, scale: 4, format: "gtiff-cad", background: "white"});
        expect(e.previewImg.src).toBe("blob:preview-1");
        expect(e.previewImg.hidden).toBe(false);
        type(e.turnBox, "20");
        await c.run(ox.DRY_DELAY);
        expect(previews().pop().body.turn).toBe(20);
        expect(e.previewImg.src).toBe("blob:preview-2");
        expect(revoked).toEqual(["blob:preview-1"]);
        answer = () => Promise.resolve({status: 204, ok: true});
        type(e.turnBox, "21");
        await c.run(ox.DRY_DELAY);
        expect(e.previewImg.hidden).toBe(true);
        expect(e.previewNote.textContent).toBe("No preview for this export.");
        expect(revoked).toEqual(["blob:preview-1", "blob:preview-2"]);
        dialog.hide();
        await flush();
    });

    test("a late preview is dropped, and one answering after the dialog closed too", async () => {
        const pending = [];
        const {dialog, c, e} = await ready(withPreview(() => new Promise(resolve => pending.push(resolve))));
        type(e.turnBox, "10");
        await c.run(ox.DRY_DELAY);
        const png = n => ({status: 200, ok: true, blob: () => Promise.resolve(new Blob([n]))});
        // The second answers first, then the first, late
        pending[1](png("second"));
        await flush();
        pending[0](png("first"));
        await flush();
        expect(made.length).toBe(1);
        expect(e.previewImg.src).toBe("blob:preview-1");
        type(e.turnBox, "11");
        await c.run(ox.DRY_DELAY);
        dialog.hide();
        pending[2](png("third"));
        await flush();
        expect(made.length).toBe(1);
        expect(revoked).toEqual(["blob:preview-1"]);
    });
});
