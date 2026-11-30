// Release sweep (the release-check skill): every page TweakUI touches with every feature on, at desktop and phone
// width: the Dashboard with a task open, the settings page, Storage, Performance, Administration > TweakUI, a task's
// 2D map, its project's map and the 3D view. Reports console errors, a feature's guarded error ("TweakUI <feature>:"),
// failed requests and pages wider than the screen; turns every boolean setting on and puts the account's settings
// back as they were afterwards. Screenshots go to OUTDIR.
//   node dev/sweep.js BASE USER PASSWORD OUTDIR [PROJECT/TASK]
// Without PROJECT/TASK: the first completed task with an orthophoto and a textured model. Exit 1 when something is
// reported. EXPECTED lists what WebODM itself answers (the release-check skill's expected errors).
const path = require("path");
const fs = require("fs");
const {chromium} = require(path.join(__dirname, "..", "node_modules", "playwright"));
const [base, user, password, out, wanted] = process.argv.slice(2);
fs.mkdirSync(out, {recursive: true});

// WebODM's own: a thermal task's Dashboard thumbnail, the 3D view saving its camera, dev mode's livereload
const EXPECTED = [/\/thumbnail\?size=/, /\/3d\/scene/, /livereload|35729|ERR_CONNECTION_REFUSED/,
    /Failed to load resource: the server responded with a status of 404/];
const WIDTHS = [{name: "desktop", viewport: {width: 1400, height: 900}},
    {name: "phone", viewport: {width: 390, height: 800}, isMobile: true, hasTouch: true}];

(async () => {
    const browser = await chromium.launch({headless: true});
    const login = await browser.newContext();
    const lp = await login.newPage();
    // WebODM's Windows app (single-user) logs in whoever opens /; elsewhere, the login form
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
    const problems = [];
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
        const pages = [
            ["dashboard", `/dashboard/?project_task_open=${project}&project_task_expanded=${task}`],
            ["settings", "/plugins/tweakui/"],
            ["storage", "/plugins/tweakui/storage/"],
            ["performance", "/plugins/tweakui/performance/"],
            ["administration", "/plugins/tweakui/admin/"],
            ["task-map", `/map/project/${project}/task/${task}/`],
            ["project-map", `/map/project/${project}/`],
            ["3d", `/3d/project/${project}/task/${task}/`]
        ];
        console.log(`WebODM at ${base}, task ${project}/${task}`);
        for (const w of WIDTHS) {
            const context = await browser.newContext(Object.assign({storageState: storage}, w));
            for (const [name, url] of pages) {
                const page = await context.newPage();
                const seen = [];
                const note = text => { if (!EXPECTED.some(re => re.test(text))) seen.push(text); };
                page.on("console", m => { if (m.type() === "error" || /^TweakUI /.test(m.text())) note(m.text()); });
                page.on("pageerror", e => note("pageerror " + e.message));
                page.on("response", r => { if (r.status() >= 400) note(r.status() + " " + r.url()); });
                await page.goto(base + url, {waitUntil: "domcontentloaded", timeout: 60000});
                await page.waitForTimeout(name === "3d" || name.endsWith("map") ? 6000 : 3000);
                const state = await page.evaluate(() => ({
                    tweakui: document.documentElement.classList.contains("tweakui"),
                    wide: document.documentElement.scrollWidth > window.innerWidth + 1
                }));
                if (!state.tweakui) seen.push("html.tweakui not set");
                if (state.wide) seen.push("wider than the screen");
                await page.screenshot({path: path.join(out, `${w.name}-${name}.png`)});
                console.log(`${seen.length ? "PROBLEM" : "ok     "} ${w.name} ${name}${seen.length ? ": " + seen.join(" | ") : ""}`);
                seen.forEach(s => problems.push(`${w.name} ${name}: ${s}`));
                await page.close();
            }
            await context.close();
        }
    } finally {
        await api("PATCH", "/api/plugins/tweakui/settings", before);
        const now = await api("GET", "/api/plugins/tweakui/settings");
        console.log("settings restored:", JSON.stringify(now) === JSON.stringify(before));
        await browser.close();
    }
    console.log(problems.length ? `${problems.length} problem(s)` : "nothing to report");
    process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
