// Live check of Advanced Map Export's Turn row (the live-check skill): on the 2D map, a rectangle drawn and the Export
// dialog opened; the dial dragged and the box typed, the sentence, the size line and the preview following; a turned
// PNG with the North Arrow exported through the worker and saved to OUTDIR; KMZ greying the dial; then a phone width.
// Turns ortho_export on, and the unit system and the dialog's remembered choices back as they were. Screenshots go
// to OUTDIR. The export's folder on the server is WebODM's to clean (after 24 hours); the skill removes it.
//   node dev/export-turn-check.js BASE USER PASSWORD OUTDIR TASK [PROJECT]
const path = require("path");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const fs = require("fs");
const [base, user, password, out, taskId, project = "1"] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});
const log = (...a) => console.log(...a);
const STORE = "tweakui-ortho-export";

(async () => {
    const browser = await chromium.launch({headless: true});
    const context = await browser.newContext({viewport: {width: 1400, height: 900}, acceptDownloads: true});
    const page = await context.newPage();
    const errors = [];
    page.on("console", m => { if (m.type() === "error" && !/livereload|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text()); });
    page.on("pageerror", e => errors.push("pageerror " + e.message));
    const previews = [];
    page.on("response", r => {
        const req = r.request();
        if (req.url().includes("/api/plugins/tweakui/export") && req.method() === "POST" && (req.postData() || "").includes('"preview":true')) {
            previews.push(r.status());
        }
    });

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
    const kept = await page.evaluate(store => [localStorage.getItem("unit_system"), localStorage.getItem(store)], STORE);
    const shot = name => page.screenshot({path: path.join(out, name + ".png")});
    const text = sel => page.textContent(sel);
    const previewSrc = () => page.$eval(".tweakui-export-preview img", i => i.hidden ? "" : i.src);
    const waitPreview = async old => {
        await page.waitForFunction(o => {
            const i = document.querySelector(".tweakui-export-preview img");
            return i && !i.hidden && i.src !== o && i.complete && i.naturalWidth > 0;
        }, old, {timeout: 20000});
        return page.$eval(".tweakui-export-preview img", i => [i.naturalWidth, i.naturalHeight]);
    };
    try {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: true});
        await page.evaluate(store => { localStorage.setItem("unit_system", "metric"); localStorage.removeItem(store); }, STORE);
        await page.goto(`${base}/map/project/${project}/task/${taskId}/`);
        await page.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await page.waitForTimeout(2500);
        await page.click(".tweakui-ex-button");
        const box = await page.locator(".leaflet-container").first().boundingBox();
        const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
        await page.click('.tweakui-ex-panel [data-kind="rectangle"]');
        await page.mouse.move(cx - 160, cy - 100);
        await page.mouse.down();
        await page.mouse.move(cx + 80, cy + 60, {steps: 6});
        await page.mouse.up();
        await page.waitForTimeout(300);
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForFunction(() => /px,/.test((document.querySelector(".tweakui-export-result") || {}).textContent || ""), null, {timeout: 20000});
        log("north up:", await text(".tweakui-export-turn-text"), "| result:", await text(".tweakui-export-result"));
        log("preview north up px:", await waitPreview(""));

        // The dial dragged 30° anticlockwise from its top: the card turns 27° (DIAL_GAIN), up 27° east of north
        const dial = await page.locator(".tweakui-export-dial").boundingBox();
        const dx = dial.x + dial.width / 2, dy = dial.y + dial.height / 2;
        let old = await previewSrc();
        await page.mouse.move(dx, dy - 30);
        await page.mouse.down();
        for (let a = 0; a <= 30; a += 5) {
            const t = a * Math.PI / 180;
            await page.mouse.move(dx - 30 * Math.sin(t), dy - 30 * Math.cos(t));
        }
        await page.mouse.up();
        log("dragged:", await page.inputValue(".tweakui-export-turn-box"), "|", await text(".tweakui-export-turn-text"));
        await page.waitForFunction(() => /turned/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000});
        log("result:", await text(".tweakui-export-result"));
        log("preview turned px:", await waitPreview(old));
        // Typed, with a decimal comma
        old = await previewSrc();
        await page.fill(".tweakui-export-turn-box", "-22,5");
        await page.waitForFunction(() => /turned -22.5/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000});
        log("typed -22,5:", await text(".tweakui-export-turn-text"), "| preview px:", await waitPreview(old));
        // PNG with the North Arrow
        await page.selectOption(".tweakui-export select[aria-label=Format]", "png");
        old = await previewSrc();
        await page.check(".tweakui-export-arrow input");
        log("preview with arrow px:", await waitPreview(old));
        await shot("1-turned-dialog");
        const turnRow = await page.locator(".tweakui-export-turn").boundingBox();
        await page.screenshot({path: path.join(out, "1b-turn-row.png"), clip: {x: turnRow.x - 10, y: turnRow.y - 10, width: 560, height: 360}});
        const [download] = await Promise.all([
            page.waitForEvent("download", {timeout: 120000}),
            page.click(".tweakui-export .btn-primary.save")
        ]);
        const saved = path.join(out, download.suggestedFilename());
        await download.saveAs(saved);
        log("downloaded:", download.suggestedFilename(), fs.statSync(saved).size, "bytes");

        // KMZ greys the dial
        await page.click(".tweakui-export-arrow").catch(() => {});
        await page.waitForTimeout(500);
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForSelector(".tweakui-export-turn-box", {timeout: 15000});
        await page.waitForTimeout(1500);
        log("reopened: turn", await page.inputValue(".tweakui-export-turn-box"), "| arrow remembered:",
            await page.isChecked(".tweakui-export-arrow input"));
        await page.selectOption(".tweakui-export select[aria-label=Format]", "kmz");
        log("kmz:", await text(".tweakui-export-turn-text"), "| box disabled:", await page.isDisabled(".tweakui-export-turn-box"),
            "| arrow shown:", await page.isVisible(".tweakui-export-arrow"));
        await shot("2-kmz-greyed");
        await page.selectOption(".tweakui-export select[aria-label=Format]", "png");

        // Phone width
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForTimeout(800);
        await page.locator(".tweakui-export-turn").scrollIntoViewIfNeeded();
        await shot("3-phone");
        log("phone: turn row wider than screen:", await page.evaluate(() =>
            document.querySelector(".tweakui-export-turn").getBoundingClientRect().right > innerWidth));
        log("preview answers:", previews.join(","));
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: before.ortho_export});
        await page.evaluate(([store, k]) => {
            if (k[0] === null) localStorage.removeItem("unit_system"); else localStorage.setItem("unit_system", k[0]);
            if (k[1] === null) localStorage.removeItem(store); else localStorage.setItem(store, k[1]);
        }, [STORE, kept]);
        log("settings restored:", (await api("GET", "/api/plugins/tweakui/settings")).ortho_export === before.ortho_export);
        log("console errors:", errors);
        await browser.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
