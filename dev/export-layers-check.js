// Live check of Advanced Map Export's layers (the live-check skill): on a task's map showing the Surface Model, the
// Export control's dialog starts with it ticked in the map's colours, and the orthophoto and Surface Model download as
// one zip; on Plant Health, an area's index values; from Download Assets on the Dashboard, the Surface Model
// (Advanced) entry and an ASCII Grid; the dialog at phone width. Turns ortho_export on and back. Screenshots and the
// downloads go to OUTDIR.
//   node dev/export-layers-check.js BASE USER PASSWORD OUTDIR TASK PROJECT
const path = require("path");
const fs = require("fs");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const [base, user, password, out, task, project] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});
const log = (...a) => console.log(...a);

(async () => {
    const browser = await chromium.launch({headless: true});
    const context = await browser.newContext({viewport: {width: 1400, height: 950}, acceptDownloads: true});
    const page = await context.newPage();
    const errors = [], posts = [];
    page.on("console", m => { if (m.type() === "error" && !/livereload|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text()); });
    page.on("pageerror", e => errors.push("pageerror " + e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()); });
    page.on("request", r => {
        if (r.url().includes("/api/plugins/tweakui/export") && r.method() === "POST") posts.push({url: r.url(), body: JSON.parse(r.postData() || "{}")});
    });
    // WebODM's Windows app (single-user) logs in whoever opens /; elsewhere, the login form
    await page.goto(base + "/");
    if (new URL(page.url()).pathname.startsWith("/login")) {
        await page.fill("#id_username", user);
        await page.fill("#id_password", password);
        await Promise.all([page.waitForNavigation(), page.click("button[type=submit], input[type=submit]")]);
    }
    const api = (method, url, body) => page.evaluate(async ([method, url, body]) => {
        const csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1];
        const r = await fetch(url, {method, headers: {"Content-Type": "application/json", "X-CSRFToken": csrf}, body: body ? JSON.stringify(body) : undefined});
        return r.json();
    }, [method, url, body]);
    const before = await api("GET", "/api/plugins/tweakui/settings");
    const shot = name => page.screenshot({path: path.join(out, name + ".png")});
    const lines = () => page.evaluate(() => [...document.querySelectorAll(".tweakui-export .tweakui-export-layer, .tweakui-export .tweakui-export-layer-head")]
        .map(n => n.textContent.trim().slice(0, 60)));
    // A task's map showing a layer, through WebODM's map type buttons (Surface Model, Plant Health)
    async function mapOf(pg, title) {
        await pg.goto(`${base}/map/project/${project}/task/${task}/`);
        await pg.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await pg.click(`.map-type-selector button[title="${title}"]`);
        await pg.waitForTimeout(3000);
    }
    const ready = () => page.waitForFunction(() => {
        const r = document.querySelector(".tweakui-export-result");
        return r && /px|Tick|outside|no /.test(r.textContent);
    }, null, {timeout: 30000});
    async function download(name) {
        const dl = page.waitForEvent("download", {timeout: 180000});
        await page.click(".tweakui-export .btn-primary.save");
        const d = await dl;
        const file = path.join(out, d.suggestedFilename());
        await d.saveAs(file);
        log(name, "downloaded:", d.suggestedFilename(), fs.statSync(file).size, "bytes");
    }
    try {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: true});

        // The map showing the Surface Model
        await mapOf(page, "Surface Model");
        await page.click(".tweakui-ex-button");
        await page.click(".tweakui-ex-whole");
        await page.waitForSelector(".tweakui-export .tweakui-export-layer", {timeout: 30000});
        await ready();
        await page.waitForTimeout(800);
        log("dsm map: row label:", await page.textContent(".tweakui-export .tweakui-export-row:has(.tweakui-export-layers) .control-label"));
        log("dsm map: ticked:", await page.evaluate(() => [...document.querySelectorAll(".tweakui-export .tweakui-export-layer-head input")].map(b => b.checked)));
        log("dsm map: result:", JSON.stringify(await page.textContent(".tweakui-export-result")));
        // The orthophoto ticked too, as a JPEG; the Surface Model painted as PNG, 8x
        await page.check(".tweakui-export .tweakui-export-layer-head:has-text('Orthophoto') input");
        await page.selectOption(".tweakui-export select[aria-label=Format]", "jpg");
        await page.selectOption(".tweakui-export select[aria-label='Surface Model format']", "png");
        await page.click('.tweakui-export [data-preset="8"]');
        await page.waitForTimeout(2500);
        await ready();
        log("both: result:", JSON.stringify(await page.textContent(".tweakui-export-result")));
        log("both: request:", JSON.stringify(posts.filter(p => p.body.dry_run).pop()).slice(0, 500));
        await shot("1-dialog-layers");
        await download("both");
        await page.waitForTimeout(800);

        // Plant Health: an area's index values
        await mapOf(page, "Plant Health");
        await page.click(".tweakui-ex-button");
        await page.click('.tweakui-ex-panel [data-kind="rectangle"]');
        const b = await page.locator(".leaflet-container").first().boundingBox();
        const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        await page.mouse.move(cx - 120, cy - 90);
        await page.mouse.down();
        await page.mouse.move(cx + 120, cy + 90, {steps: 6});
        await page.mouse.up();
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForSelector(".tweakui-export .tweakui-export-layer", {timeout: 30000});
        await ready();
        log("plant: layers:", await lines());
        await page.selectOption(".tweakui-export select[aria-label='Plant Health format']", "gtiff-raw").catch(async () => {
            await page.selectOption(".tweakui-export select[aria-label='Thermal format']", "gtiff-raw");
        });
        await page.waitForTimeout(2000);
        await ready();
        log("plant: result:", JSON.stringify(await page.textContent(".tweakui-export-result")));
        await shot("2-dialog-plant");
        await download("plant");
        await page.waitForTimeout(800);

        // Download Assets on the Dashboard: Surface Model (Advanced), as an ASCII Grid
        await page.goto(`${base}/dashboard/?project_task_open=${project}&project_task_expanded=${task}`);
        await page.waitForSelector(".expanded-panel", {timeout: 20000});
        // The task's own row (other tasks may be expanded too), marked by its exact name
        const name = (await api("GET", `/api/projects/${project}/tasks/${task}/`)).name;
        await page.evaluate(name => {
            const row = [...document.querySelectorAll(".task-list-item")]
                .filter(r => r.querySelector(".expanded-panel") && (r.querySelector(".name-link") || {}).textContent === name)[0];
            row.setAttribute("data-check", "task");
        }, name);
        const panel = '[data-check="task"] .expanded-panel';
        await page.click(`${panel} .asset-download-buttons .dropdown-toggle`);
        const entries = await page.evaluate(sel => [...document.querySelectorAll(sel)].map(li => li.textContent.trim()),
            `${panel} .asset-download-buttons .dropdown-menu li`);
        log("menu:", entries.filter(t => /Model|Orthophoto/.test(t)));
        await page.click(`${panel} .tweakui-ortho-export-entry[data-layer="dsm"] a`);
        await page.waitForSelector(".tweakui-export .tweakui-export-layer", {timeout: 30000});
        await ready();
        await page.selectOption(".tweakui-export select[aria-label='Surface Model format']", "asc");
        await page.click('.tweakui-export [data-preset="4"]');
        await page.waitForTimeout(2000);
        await ready();
        log("asc: result:", JSON.stringify(await page.textContent(".tweakui-export-result")));
        await download("asc");

        // Phone width
        const phone = await browser.newContext({viewport: {width: 390, height: 800}, hasTouch: true, isMobile: true, storageState: await context.storageState()});
        const mp = await phone.newPage();
        await mapOf(mp, "Surface Model");
        await mp.tap(".tweakui-ex-button");
        await mp.tap(".tweakui-ex-whole");
        await mp.waitForSelector(".tweakui-export .tweakui-export-layer", {timeout: 30000});
        await mp.waitForTimeout(2500);
        await mp.screenshot({path: path.join(out, "3-phone.png"), fullPage: false});
        log("phone: wider than screen:", await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth));
        await phone.close();
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: before.ortho_export});
        log("restored ortho_export:", (await api("GET", "/api/plugins/tweakui/settings")).ortho_export);
        log("console errors:", errors);
        await browser.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
