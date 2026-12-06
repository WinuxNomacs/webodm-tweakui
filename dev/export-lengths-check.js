// Live check of Advanced Map Export's lengths on the 2D map (the live-check skill): a rectangle's lengths on its
// sides and in the panel, a width typed (the first corner staying), a length clicked on the map picking its box, the
// rotate handle turning it, the unit system changed, the dialog's ground size for the unturned rectangle, and for the
// turned one the dial following it (at its size, then a quarter turn on, then off its quarter turns); an
// L-shaped polygon's side typed (it stays square); a circle's radius, diameter and circumference; then a phone width. Turns
// ortho_export on and the unit system back as they were. Screenshots go to OUTDIR. Only dry runs: nothing exported.
//   node dev/export-lengths-check.js BASE USER PASSWORD OUTDIR TASK [PROJECT]
const path = require("path");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const fs = require("fs");
const [base, user, password, out, taskId, project = "1"] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});
const log = (...a) => console.log(...a);

(async () => {
    const browser = await chromium.launch({headless: true});
    const context = await browser.newContext({viewport: {width: 1400, height: 900}});
    const page = await context.newPage();
    const errors = [];
    page.on("console", m => { if (m.type() === "error" && !/livereload|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text()); });
    page.on("pageerror", e => errors.push("pageerror " + e.message));
    const posts = [];
    page.on("request", r => {
        if (r.url().includes("/api/plugins/tweakui/export") && r.method() === "POST") posts.push(JSON.parse(r.postData() || "{}"));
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
    const units = await page.evaluate(() => localStorage.getItem("unit_system"));
    const shot = name => page.screenshot({path: path.join(out, name + ".png")});
    const labels = () => page.$$eval(".tweakui-ex-length span", s => s.map(x => x.textContent));
    const fields = () => page.$$eval(".tweakui-ex-length-row", rows => rows.map(r => r.querySelector("label").textContent + "=" + r.querySelector("input").value));
    const line = () => page.textContent(".tweakui-ex-shape");
    const corners = () => page.$$eval(".tweakui-ex-corner", m => m.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; }));
    try {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: true});
        await page.evaluate(() => localStorage.setItem("unit_system", "metric"));
        await page.goto(`${base}/map/project/${project}/task/${taskId}/`);
        await page.waitForSelector(".tweakui-ex-button", {timeout: 30000});
        await page.waitForTimeout(2500);
        await page.click(".tweakui-ex-button");
        const box = await page.locator(".leaflet-container").first().boundingBox();
        const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

        // A rectangle, from its top left
        await page.click('.tweakui-ex-panel [data-kind="rectangle"]');
        await page.mouse.move(cx - 150, cy - 90);
        await page.mouse.down();
        await page.mouse.move(cx + 50, cy + 30, {steps: 6});
        await page.mouse.up();
        await page.waitForTimeout(300);
        log("rectangle:", await line(), "| labels:", await labels(), "| fields:", await fields());
        log("first corner style:", await page.$eval(".tweakui-ex-first", e => [e.className, getComputedStyle(e).backgroundColor]));
        const first = (await corners())[0];
        await page.fill("#tweakui-ex-length-width", "");
        await page.type("#tweakui-ex-length-width", "25");
        await page.waitForTimeout(200);
        log("width typed 25:", await line(), "| first corner moved px:", JSON.stringify([first, (await corners())[0]]));
        await page.keyboard.press("Enter");
        // A label clicked picks its box
        await page.locator(".tweakui-ex-length span").nth(1).click();
        log("label 2 clicked, focused:", await page.evaluate(() => document.activeElement.id),
            "| marked:", await page.$$eval(".tweakui-ex-length span", s => s.map(x => x.classList.contains("tweakui-ex-picked"))));
        await page.keyboard.type("15");
        await page.waitForTimeout(200);
        log("height typed 15:", await line());
        await page.keyboard.press("Enter");
        await shot("1-rectangle");
        // A close look at the middle and rotate handles
        const m = await page.locator(".tweakui-ex-middle").boundingBox();
        await page.screenshot({path: path.join(out, "1b-handles.png"), clip: {x: m.x - 30, y: m.y - 30, width: 110, height: 80}});
        // The dialog: the rectangle built at its size
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForSelector(".tweakui-export-result", {timeout: 15000});
        await page.waitForFunction(() => /px,/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000});
        log("dialog result:", await page.textContent(".tweakui-export-result"));
        log("dry run rect:", JSON.stringify(posts[posts.length - 1].rect));
        // Set the resolution to 5 cm: 25 x 15 m is then 500 x 300 px
        await page.click(".tweakui-export-modes .btn:first-child").catch(() => {});
        const value = page.locator(".tweakui-export-value input").first();
        await value.fill("5");
        await page.waitForTimeout(1500);
        log("at 5 cm/px:", await page.textContent(".tweakui-export-result"));
        await shot("2-dialog");
        await page.keyboard.press("Escape");
        await page.waitForTimeout(800);
        if (await page.locator(".tweakui-export").count()) await page.click(".tweakui-export .close").catch(() => {});
        await page.waitForTimeout(500);

        // Turned by the rotate handle
        const rot = await page.locator(".tweakui-ex-rotate").boundingBox();
        const mid = await page.locator(".tweakui-ex-middle").boundingBox();
        const mx = mid.x + mid.width / 2, my = mid.y + mid.height / 2, r = rot.x + rot.width / 2 - mx;
        await page.mouse.move(mx + r, my);
        await page.mouse.down();
        for (let a = 1; a <= 10; a++) {
            const t = a * 3 * Math.PI / 180;
            await page.mouse.move(mx + r * Math.cos(t), my + r * Math.sin(t));
        }
        await page.mouse.up();
        await page.waitForTimeout(300);
        log("turned 30 deg:", await line(), "| labels:", await labels());
        await shot("3-turned");
        await page.click(".tweakui-ex-panel .btn-primary");
        await page.waitForFunction(() => document.querySelector(".tweakui-export-result") && /px,/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000});
        log("turned dialog result:", await page.textContent(".tweakui-export-result"), "| rect sent:", JSON.stringify(posts[posts.length - 1].rect));
        // The dial follows the rectangle: no turn sent, its size exact (500 x 300 px at 5 cm/px)
        await page.locator(".tweakui-export-value input").first().fill("5");
        await page.waitForFunction(() => /^500 x 300 px/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000})
            .catch(() => {});
        log("following:", await page.inputValue(".tweakui-export-turn-box"), "|", await page.textContent(".tweakui-export-turn-text"),
            "| turn sent:", "turn" in posts[posts.length - 1], "|", await page.textContent(".tweakui-export-result"));
        await page.waitForFunction(() => { const i = document.querySelector(".tweakui-export-preview img"); return i && !i.hidden && i.complete && i.naturalWidth > 0; },
            null, {timeout: 20000});
        await page.locator(".tweakui-export-turn").scrollIntoViewIfNeeded();
        await shot("3b-turned-dialog");
        // A quarter turn on (Shift+Right six times): still exact, the sides swapped
        await page.focus(".tweakui-export-dial");
        for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
        await page.waitForFunction(() => /^300 x 500 px/.test(document.querySelector(".tweakui-export-result").textContent), null, {timeout: 20000})
            .catch(() => {});
        log("quarter on:", await page.inputValue(".tweakui-export-turn-box"), "|", await page.textContent(".tweakui-export-result"));
        // Off its quarter turns: the box around it, and the sentence says so
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(1500);
        log("off:", await page.textContent(".tweakui-export-turn-text"), "|", await page.textContent(".tweakui-export-result"));
        await page.click(".tweakui-export .close").catch(() => {});
        await page.waitForTimeout(500);

        // Feet
        await page.evaluate(() => { localStorage.setItem("unit_system", "imperial"); document.dispatchEvent(new CustomEvent("onUnitSystemChanged", {detail: "imperial"})); });
        log("imperial:", await line(), "| labels:", await labels());
        await page.evaluate(() => { localStorage.setItem("unit_system", "metric"); document.dispatchEvent(new CustomEvent("onUnitSystemChanged", {detail: "metric"})); });

        // An L-shaped polygon, clockwise from its top left
        await page.click('.tweakui-ex-panel [data-kind="polygon"]');
        const L = [[-150, -100], [50, -100], [50, 100], [-30, 100], [-30, 0], [-150, 0]];
        for (const [x, y] of L) { await page.mouse.click(cx + x, cy + y); await page.waitForTimeout(450); }
        await page.click(".tweakui-ex-panel .btn:has-text('Finish')");
        await page.waitForTimeout(300);
        log("polygon:", await line(), "| fields:", await fields());
        const side1 = page.locator("#tweakui-ex-length-side0");
        const top = parseFloat(await side1.inputValue());
        await side1.fill(String((top + 5).toFixed(2)));
        await page.waitForTimeout(200);
        await page.keyboard.press("Enter");
        log("side 1 + 5 m:", await fields());
        await shot("4-polygon");

        // A circle
        await page.click('.tweakui-ex-panel [data-kind="circle"]');
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        await page.mouse.move(cx + 80, cy, {steps: 5});
        await page.mouse.up();
        await page.waitForTimeout(300);
        await page.fill("#tweakui-ex-length-radius", "12");
        await page.waitForTimeout(200);
        log("circle radius 12:", await fields());
        await page.fill("#tweakui-ex-length-diameter", "20");
        await page.waitForTimeout(200);
        await page.keyboard.press("Enter");
        log("circle diameter 20:", await line(), "| labels:", await labels(), "| fields:", await fields(),
            "| rotate handle:", await page.locator(".tweakui-ex-rotate").count());
        await shot("5-circle");

        // Phone width
        await page.setViewportSize({width: 390, height: 844});
        await page.waitForTimeout(800);
        await shot("6-phone");
        log("phone: panel wider than screen:", await page.evaluate(() => document.querySelector(".tweakui-ex-panel").getBoundingClientRect().right > innerWidth));
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", {ortho_export: before.ortho_export});
        await page.evaluate(u => { if (u === null) localStorage.removeItem("unit_system"); else localStorage.setItem("unit_system", u); }, units);
        log("settings restored:", (await api("GET", "/api/plugins/tweakui/settings")).ortho_export === before.ortho_export);
        log("console errors:", errors);
        await browser.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
