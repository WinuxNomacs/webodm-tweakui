// Two tasks in one export from a task's map, the other through Ortho Overlays (the live-check skill; for 3.3.2, whose
// project map shows one of two near-identical imported tasks): a polygon, PNG at 8x, downloaded to OUTDIR.
//   node dev/export-several-check.js BASE USER PASSWORD OUTDIR TASK PROJECT
const path = require("path");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const [base, user, password, out, task, project] = process.argv.slice(2);
(async () => {
    const browser = await chromium.launch({headless: true});
    const page = await (await browser.newContext({viewport: {width: 1400, height: 900}, acceptDownloads: true})).newPage();
    const errors = [];
    page.on("console", m => { if (m.type() === "error" && !/livereload|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text()); });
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
    try {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: true, other_tasks: true});
        await page.goto(`${base}/map/project/${project}/task/${task}/`);
        await page.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await page.waitForTimeout(2500);
        await page.click(".tweakui-other-tasks-button");
        await page.waitForSelector(".tweakui-other-tasks-list input[type=checkbox]", {timeout: 15000});
        await page.locator(".tweakui-other-tasks-list input[type=checkbox]").first().check();
        await page.waitForTimeout(2500);
        await page.locator(".tweakui-other-tasks-panel .close-button").click().catch(() => {});
        await page.click(".tweakui-ex-button");
        await page.click('.tweakui-ex-panel [data-kind="polygon"]');
        const b = await page.locator(".leaflet-container").first().boundingBox();
        const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
        for (const [dx, dy] of [[-90, -60], [90, -70], [60, 80]]) { await page.mouse.click(cx + dx, cy + dy); await page.waitForTimeout(450); }
        await page.click(".tweakui-ex-panel .tweakui-ex-actions .btn-default"); // Finish
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForSelector(".tweakui-export .tweakui-export-task", {state: "visible", timeout: 20000});
        await page.waitForTimeout(2000);
        for (const c of await page.locator(".tweakui-export-task input:not(:disabled):not(:checked)").all()) await c.check();
        await page.selectOption(".tweakui-export select[aria-label=Format]", "png");
        await page.click('.tweakui-export [data-preset="8"]');
        await page.waitForTimeout(2500);
        console.log("tasks:", await page.evaluate(() => [...document.querySelectorAll(".tweakui-export-task")].map(t => (t.querySelector("input").checked ? "[x] " : "[ ] ") + t.textContent.trim())));
        console.log("result:", JSON.stringify(await page.textContent(".tweakui-export-result")));
        const dl = page.waitForEvent("download", {timeout: 180000});
        await page.click(".tweakui-export .btn-primary.save");
        const d = await dl;
        const file = path.join(out, d.suggestedFilename());
        await d.saveAs(file);
        console.log("downloaded:", d.suggestedFilename());
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: before.ortho_export, other_tasks: before.other_tasks});
        console.log("restored:", JSON.stringify(await api("GET", "/api/plugins/tweakui/settings")).match(/"(ortho_export|other_tasks)":\w+/g));
        console.log("errors:", errors);
        await browser.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
