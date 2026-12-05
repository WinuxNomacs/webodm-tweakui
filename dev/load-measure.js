// How much TweakUI's files cost a page load (the WebODM 4.1.1 compatibility phase: 4.1.1 answers "no-store" for
// every response without a Cache-Control header, plugin files included). Every boolean setting on, then for each
// page a cold load (a new browser context, empty cache) and two warm ones (the same context): the requests under
// /plugins/tweakui/, how many came from the browser's cache without asking, the bytes over the wire (a file
// revalidated, which Chrome reports as a 200 from its cache, costs only its headers), the Cache-Control they were
// answered with, and the time to the load event. Puts the account's settings back.
//   node dev/load-measure.js BASE USER PASSWORD [PROJECT/TASK] > out.json
// Without PROJECT/TASK: the first completed task with an orthophoto and a textured model.
const path = require("path");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const [base, user, password, wanted] = process.argv.slice(2);
const WARM = 2;

(async () => {
    const browser = await chromium.launch({headless: true});
    const login = await browser.newContext();
    const lp = await login.newPage();
    await lp.goto(base + "/");
    if (new URL(lp.url()).pathname.startsWith("/login")) {
        await lp.fill("#id_username", user);
        await lp.fill("#id_password", password);
        await Promise.all([lp.waitForNavigation(), lp.click("button[type=submit], input[type=submit]")]);
    }
    const api = (method, url, body) => lp.evaluate(async ([method, url, body]) => {
        const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1];
        const r = await fetch(url, {method, headers: {"Content-Type": "application/json", "X-CSRFToken": csrf},
            body: body ? JSON.stringify(body) : undefined});
        return r.json();
    }, [method, url, body]);
    const storage = await login.storageState();
    const before = await api("GET", "/api/plugins/tweakui/settings");
    const report = {base, version: null, pages: []};
    try {
        const on = {};
        Object.keys(before).forEach(k => { if (typeof before[k] === "boolean") on[k] = true; });
        await api("PATCH", "/api/plugins/tweakui/settings", on);

        let project, task;
        if (wanted) [project, task] = wanted.split("/");
        else {
            for (const p of await api("GET", "/api/projects/?ordering=-created_at")) {
                for (const t of await api("GET", `/api/projects/${p.id}/tasks/`)) {
                    if (!task && t.status === 40 && t.available_assets.includes("orthophoto.tif") &&
                        t.available_assets.includes("textured_model.zip")) { project = p.id; task = t.id; }
                }
            }
        }
        if (!task) throw new Error("No completed task with an orthophoto and a textured model");
        report.task = `${project}/${task}`;
        const pages = [
            ["dashboard", `/dashboard/?project_task_open=${project}&project_task_expanded=${task}`],
            ["task-map", `/map/project/${project}/task/${task}/`],
            ["3d", `/3d/project/${project}/task/${task}/`],
            ["settings", "/plugins/tweakui/"]
        ];
        for (const [name, url] of pages) {
            const context = await browser.newContext({storageState: storage, viewport: {width: 1400, height: 900}});
            const runs = [];
            for (let i = 0; i <= WARM; i++) runs.push(Object.assign({run: i === 0 ? "cold" : "warm" + i}, await load(context, url)));
            await context.close();
            report.pages.push({page: name, runs});
        }
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", before);
        await browser.close();
    }
    console.log(JSON.stringify(report, null, 1));
})().catch(e => {
    console.error(e);
    process.exit(1);
});

// One load of url in context, measured through the DevTools protocol
async function load(context, url) {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    const reqs = new Map();
    cdp.on("Network.requestWillBeSent", e => {
        if (e.request.url.includes("/plugins/tweakui/")) reqs.set(e.requestId, {url: e.request.url, bytes: 0});
    });
    cdp.on("Network.requestServedFromCache", e => { if (reqs.has(e.requestId)) reqs.get(e.requestId).cache = "memory"; });
    cdp.on("Network.responseReceived", e => {
        const r = reqs.get(e.requestId);
        if (!r) return;
        r.status = e.response.status;
        if (e.response.fromDiskCache) r.cache = "disk";
        const h = e.response.headers;
        r.cacheControl = h["Cache-Control"] || h["cache-control"] || "";
    });
    cdp.on("Network.loadingFinished", e => { if (reqs.has(e.requestId)) reqs.get(e.requestId).bytes = e.encodedDataLength; });
    const start = Date.now();
    await page.goto(base + url, {waitUntil: "load", timeout: 120000});
    const loadMs = Date.now() - start;
    await page.waitForTimeout(4000);
    await page.close();
    const list = [...reqs.values()];
    const controls = {};
    list.forEach(r => { controls[r.cacheControl] = (controls[r.cacheControl] || 0) + 1; });
    return {
        loadMs,
        requests: list.length,
        fromCache: list.filter(r => r.cache).length,
        bytes: list.reduce((n, r) => n + (r.bytes || 0), 0),
        cacheControl: controls
    };
}
