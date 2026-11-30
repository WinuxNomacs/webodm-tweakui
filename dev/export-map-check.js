// Live check of Advanced Map Export's 2D map control (the live-check skill): on a task's map each shape, the
// map not panning and WebODM's popup not opening while drawing, a corner dragged, the dialog's request with the area,
// Ortho Overlays' task in the Tasks list; on the project's map several tasks in one export, downloaded; at phone
// width a rectangle drawn with a finger. Turns ortho_export and other_tasks on and back. Screenshots and the download
// go to OUTDIR. SKIP_PROJECT=1 leaves out the project's map (WebODM shows only one of two near-identical tasks there).
//   node dev/export-map-check.js BASE USER PASSWORD OUTDIR TASK [PROJECT]
const path = require("path");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const fs = require("fs");
const [base, user, password, out, taskId, project = "1"] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});
const log = (...a) => console.log(...a);

(async () => {
    const browser = await chromium.launch({headless: true});
    const context = await browser.newContext({viewport: {width: 1400, height: 900}, acceptDownloads: true});
    const page = await context.newPage();
    const errors = [];
    page.on("console", m => { if (m.type() === "error" && !/livereload/.test(m.text())) errors.push(m.text()); });
    page.on("pageerror", e => errors.push("pageerror " + e.message));
    const posts = [];
    page.on("request", r => { if (r.url().includes("/api/plugins/tweakui/export") && r.method() === "POST") posts.push({url: r.url(), body: JSON.parse(r.postData() || "{}")}); });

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
    log("settings before:", {ortho_export: before.ortho_export, other_tasks: before.other_tasks});
    const shot = name => page.screenshot({path: path.join(out, name + ".png")});
    try {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: true, other_tasks: true});

        // A task's map
        await page.goto(`${base}/map/project/${project}/task/${taskId}/`);
        await page.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await page.waitForTimeout(2500);
        log("html.tweakui:", await page.evaluate(() => document.documentElement.classList.contains("tweakui")));
        await page.click(".tweakui-ex-button");
        await shot("1-panel");
        const box = await page.locator(".leaflet-container").first().boundingBox();
        const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
        const popups = () => page.locator(".leaflet-popup").count();

        // Rectangle
        await page.click('.tweakui-ex-panel [data-kind="rectangle"]');
        const center0 = await page.evaluate(() => document.querySelector(".leaflet-map-pane").style.transform);
        await page.mouse.move(cx - 120, cy - 80);
        await page.mouse.down();
        await page.mouse.move(cx, cy, {steps: 5});
        await page.mouse.move(cx + 120, cy + 80, {steps: 5});
        await page.mouse.up();
        await page.waitForTimeout(300);
        log("rectangle: map didn't pan:", center0 === await page.evaluate(() => document.querySelector(".leaflet-map-pane").style.transform),
            "popup:", await popups(), "line:", await page.textContent(".tweakui-ex-shape"),
            "handles:", await page.locator(".tweakui-ex-handle").count());
        await shot("2-rectangle");
        // Drag a corner handle outwards, then the middle
        const corner = await page.locator(".tweakui-ex-corner").first().boundingBox();
        await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
        await page.mouse.down();
        await page.mouse.move(corner.x - 60, corner.y - 40, {steps: 6});
        await page.mouse.up();
        log("after corner drag:", await page.textContent(".tweakui-ex-shape"), "popup:", await popups());
        await shot("3-reshaped");

        // Export Area: the dialog
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForSelector(".tweakui-export .tweakui-export-about", {state: "visible", timeout: 20000});
        await page.waitForFunction(() => /px/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000});
        log("dialog about:", await page.textContent(".tweakui-export-about"));
        log("dialog result:", await page.textContent(".tweakui-export-result"));
        log("tasks row hidden:", await page.evaluate(() => document.querySelector(".tweakui-export .tweakui-export-task").closest(".row").hidden));
        log("last POST:", JSON.stringify(posts[posts.length - 1]).slice(0, 300));
        await shot("4-dialog-area");
        await page.click(".tweakui-export .modal-footer .btn-default");
        await page.waitForTimeout(800);

        // Circle
        await page.click('.tweakui-ex-panel [data-kind="circle"]');
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 100, cy, {steps: 5});
        await page.mouse.up();
        log("circle:", await page.textContent(".tweakui-ex-shape"), "handles:", await page.locator(".tweakui-ex-handle").count(), "popup:", await popups());
        await shot("5-circle");

        // Polygon: four clicks, then the first corner
        await page.click('.tweakui-ex-panel [data-kind="polygon"]');
        const pts = [[-100, -60], [100, -80], [120, 70], [-80, 90]];
        for (const [dx, dy] of pts) { await page.mouse.click(cx + dx, cy + dy); await page.waitForTimeout(450); }
        log("polygon hint:", await page.textContent(".tweakui-ex-hint"));
        await page.keyboard.press("Backspace");
        log("after Backspace:", await page.textContent(".tweakui-ex-hint"));
        await page.mouse.click(cx - 80, cy + 90);
        await page.waitForTimeout(450);
        await page.mouse.click(cx - 100, cy - 60);
        await page.waitForTimeout(400);
        log("polygon:", await page.textContent(".tweakui-ex-shape"), "handles:", await page.locator(".tweakui-ex-handle").count(), "popup:", await popups());
        await shot("6-polygon");

        // Esc cancels a drawing
        await page.click('.tweakui-ex-panel [data-kind="rectangle"]');
        await page.keyboard.press("Escape");
        log("after Esc, drawing class:", await page.evaluate(() => !!document.querySelector(".tweakui-ex-drawing")));

        // Clear, close; WebODM's popup still opens on a click
        await page.click(".tweakui-ex-panel .close");
        await page.mouse.click(cx + 10, cy + 10);
        await page.waitForTimeout(1500);
        log("popup when not drawing:", await popups());
        await page.keyboard.press("Escape");
        const closeBtn = page.locator(".leaflet-popup-close-button");
        if (await closeBtn.count()) await closeBtn.click();

        // Ortho Overlays: tick the first other task, then Whole Map lists it
        const ov = page.locator(".tweakui-other-tasks-button");
        if (await ov.count()) {
            await ov.click();
            await page.waitForSelector(".tweakui-other-tasks-list input[type=checkbox]", {timeout: 15000});
            await page.locator(".tweakui-other-tasks-list input[type=checkbox]").first().check();
            await page.waitForTimeout(2500);
            await page.locator(".tweakui-other-tasks-panel .close-button").click().catch(() => {});
            await page.click(".tweakui-ex-button");
            await page.click(".tweakui-ex-whole");
            await page.waitForSelector(".tweakui-export .tweakui-export-task", {timeout: 20000});
            await page.waitForFunction(() => !document.querySelector(".tweakui-export-loading") || document.querySelector(".tweakui-export-loading").hidden, null, {timeout: 20000});
            await page.waitForTimeout(1200);
            log("task map Tasks list:", await page.evaluate(() => [...document.querySelectorAll(".tweakui-export-task")].map(t => (t.querySelector("input").checked ? "[x] " : "[ ] ") + t.textContent.trim())));
            await shot("7-dialog-overlays");
            await page.click(".tweakui-export .modal-footer .btn-default");
            await page.waitForTimeout(600);
            await page.click(".tweakui-ex-panel .close");
        }

        // A project's map: several tasks, one export
        if (!process.env.SKIP_PROJECT) {
        await page.goto(`${base}/map/project/${project}/`);
        await page.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await page.waitForTimeout(3000);
        await page.click(".tweakui-ex-button");
        await page.click('.tweakui-ex-panel [data-kind="rectangle"]');
        const pbox = await page.locator(".leaflet-container").first().boundingBox();
        const px = pbox.x + pbox.width / 2, py = pbox.y + pbox.height / 2;
        await page.mouse.move(px - 80, py - 60);
        await page.mouse.down();
        await page.mouse.move(px + 80, py + 60, {steps: 6});
        await page.mouse.up();
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForSelector(".tweakui-export .tweakui-export-task", {timeout: 20000});
        await page.waitForTimeout(2500);
        const listed = await page.evaluate(() => [...document.querySelectorAll(".tweakui-export-task")].map(t => (t.querySelector("input").checked ? "[x] " : "[ ] ") + (t.querySelector("input").disabled ? "(off) " : "") + t.textContent.trim()));
        log("project map Tasks list:", listed);
        // Tick every task that can be ticked
        for (const b of await page.locator(".tweakui-export-task input:not(:disabled):not(:checked)").all()) await b.check();
        // Small: 16x, PNG
        await page.selectOption(".tweakui-export select[aria-label=Format]", "gtiff-raw");
        await page.click('.tweakui-export [data-preset="16"]');
        await page.waitForTimeout(2500);
        log("project dialog subtitle:", await page.textContent(".tweakui-export-subtitle"));
        log("project dialog result:", JSON.stringify(await page.textContent(".tweakui-export-result")));
        await shot("8-dialog-several");
        const dl = page.waitForEvent("download", {timeout: 120000});
        await page.click(".tweakui-export .btn-primary.save");
        const d = await dl;
        const file = path.join(out, d.suggestedFilename());
        await d.saveAs(file);
        log("downloaded:", d.suggestedFilename(), fs.statSync(file).size, "bytes");
        log("several POST:", JSON.stringify(posts.filter(p => !p.body.dry_run).pop()).slice(0, 400));

        }
        // Phone width, real touch: a rectangle drawn with a finger
        const phone = await browser.newContext({viewport: {width: 390, height: 800}, hasTouch: true, isMobile: true, storageState: await context.storageState()});
        const mp = await phone.newPage();
        mp.on("console", m => { if (m.type() === "error" && !/livereload/.test(m.text())) errors.push("phone: " + m.text()); });
        await mp.goto(`${base}/map/project/${project}/task/${taskId}/`);
        await mp.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await mp.waitForTimeout(2500);
        await mp.tap(".tweakui-ex-button");
        await mp.tap('.tweakui-ex-panel [data-kind="rectangle"]');
        const mb = await mp.locator(".leaflet-container").first().boundingBox();
        const mx = mb.x + mb.width / 2, my = mb.y + mb.height / 3;
        const cdp = await phone.newCDPSession(mp);
        const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x, y}]});
        await touch("touchStart", mx - 70, my - 50);
        for (let i = 1; i <= 6; i++) await touch("touchMove", mx - 70 + 140 * i / 6, my - 50 + 100 * i / 6);
        await touch("touchEnd");
        await mp.waitForTimeout(400);
        log("phone: touch rectangle:", await mp.textContent(".tweakui-ex-shape").catch(() => null),
            "wider than screen:", await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth));
        await mp.screenshot({path: path.join(out, "9-phone.png")});
        // The first tap after a synthetic touch sequence is lost (also after a plain pan, TweakUI not drawing)
        await mp.tap(".tweakui-ex-panel .tweakui-ex-title");
        await mp.tap(".tweakui-ex-panel .btn-primary");
        await mp.waitForSelector(".tweakui-export .tweakui-export-about", {state: "visible", timeout: 20000});
        await mp.waitForTimeout(1500);
        await mp.screenshot({path: path.join(out, "10-phone-dialog.png")});
        await phone.close();
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: before.ortho_export, other_tasks: before.other_tasks});
        const after = await api("GET", "/api/plugins/tweakui/settings");
        log("settings restored:", {ortho_export: after.ortho_export, other_tasks: after.other_tasks});
        log("console errors:", errors);
        await browser.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
