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
                filename: "Field-7-orthophoto.tif"});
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
        Object.assign({fetch: s.fetch, $: null, navigate, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, now: c.now}, extra));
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
        expect(opened).toHaveBeenCalledWith({project: "7", task: "abc"});
    });

    test("is added once, again after WebODM redraws the list without it, and not without an Orthophoto item", () => {
        const list = menu();
        ox.addEntries(document, jest.fn());
        ox.addEntries(document, jest.fn());
        expect(list.querySelectorAll("." + ox.ENTRY).length).toBe(1);
        list.querySelector("." + ox.ENTRY).remove();
        ox.addEntries(document, jest.fn());
        expect(list.querySelectorAll("." + ox.ENTRY).length).toBe(1);
        const none = menu("dsm.tif");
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
        expect(ox.idsOf("/api/projects/3/tasks/9d04/download/dsm.tif")).toBeNull();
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
