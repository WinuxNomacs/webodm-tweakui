const core = require("../core");
const performancePage = require("../performance_page");

const GB = 1024 ** 3;

function node(extra) {
    return Object.assign({id: 1, name: "node-odx-1", online: true, last_refreshed: "2026-11-08T10:00:00Z", engine: "odx",
        engine_version: "3.8.5", version: "2.4.0", queue: 0, max_images: null, cpu_cores: 20, total_memory: 64 * GB,
        available_memory: 48 * GB, max_parallel_tasks: 1, suits_images: 1500}, extra);
}

function task(id, extra) {
    return Object.assign({id, project: {id: 3, name: "Flights"}, name: "Task " + id, created_at: "2026-11-06T10:00:00Z",
        owner: null, images: 220, seconds: 824.2, seconds_per_image: 3.75, slowest_step: {name: "Reconstruction", seconds: 101.6},
        average_gsd: 1.3, node: "node-odx-1"}, extra);
}

function report(extra) {
    return Object.assign({
        admin: false,
        nodes: [node(), node({id: 2, name: "spare", online: false, cpu_cores: null, total_memory: null, available_memory: null,
            suits_images: null})],
        server: {disk: {total: 1000 * GB, used: 900 * GB, free: 100 * GB}, memory: {total: 64 * GB, free: 2 * GB, used: 62 * GB}},
        tasks: [task("t1"), task("t2", {owner: "pat", name: "", seconds: null, seconds_per_image: null, slowest_step: null})],
        trend: null, largest: 220,
        verdicts: [{level: "warning", text: "spare is not answering."}, {level: "success", text: "node-odx-1 suits about 1,500 photos per task."}]
    }, extra);
}

function page(every = 3, history = 5) {
    document.body.innerHTML = `
      <div id="tweakui-performance" data-api="/api/plugins/tweakui/">
        <div class="tweakui-performance-head"><h3>Performance</h3>
        <div class="tweakui-performance-bar"><span class="tweakui-performance-status"></span><span class="tweakui-performance-window"></span>
          <button data-act="refresh"></button>
          <button data-act="settings" aria-expanded="false" aria-controls="tweakui-performance-settings"></button>
          <div id="tweakui-performance-settings" hidden>
          <div class="tweakui-performance-every" data-control="refresh">
            <input type="range" class="tweakui-performance-every-slider" min="1" max="10" step="1" value="${every}">
            <input type="number" id="tweakui-performance-refresh" min="1" max="10" step="1" value="${every}">
            <span class="tweakui-performance-every-status"></span>
          </div>
          <div class="tweakui-performance-every" data-control="history">
            <input type="range" class="tweakui-performance-every-slider" min="1" max="30" step="1" value="${history}">
            <input type="number" id="tweakui-performance-history" min="1" max="30" step="1" value="${history}">
            <span class="tweakui-performance-every-status"></span>
          </div>
          </div>
        </div></div>
        <div class="tweakui-performance-body"></div>
        <div class="tweakui-performance-recent"></div>
      </div>`;
    return document.getElementById("tweakui-performance");
}

// CPU counters as the API gives them: [busy, total] for the machine, and how many cores
function cpu(total, cores, load = [1.5, 1.25, 1]) {
    return {total, cores, load};
}

// A drive's counters (the API's: since the system started) and a reading of them all at `time` seconds
function drive(name, reads, writes, readBytes, writeBytes, ms, busy) {
    return {name, mounts: ["/" + name], tasks: false, reads, writes, read_bytes: readBytes, write_bytes: writeBytes,
        read_ms: ms / 2, write_ms: ms / 2, busy_ms: busy};
}
const io = (time, drives) => ({time, drives});
const json = (data, ok = true, status = 200) => Promise.resolve({ok, status, json: () => Promise.resolve(data)});

const views = [];
afterEach(() => {
    views.splice(0).forEach(v => v && v.stop());
    window.sessionStorage.clear();
    jest.useRealTimers();
});

async function started(answers, every, history) {
    const root = page(every, history);
    const fetchFn = jest.fn(() => {
        const next = answers.length > 1 ? answers.shift() : answers[0];
        return next instanceof Error ? Promise.reject(next) : next;
    });
    const view = performancePage.start(document, window, fetchFn);
    views.push(view);
    await view.loaded;
    return {root, fetchFn, view};
}

const flush = () => new Promise(r => setTimeout(r, 0));
// Each element's text nodes joined with spaces, as the page reads (jsdom has no innerText), without what is hidden
// from screen readers (a graph's scale, time line and legend)
function words(e) {
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), out = [];
    while (walker.nextNode()) {
        const parent = walker.currentNode.parentElement;
        if (!(parent && parent.closest("[aria-hidden=true]"))) out.push(walker.currentNode.nodeValue);
    }
    return out.join(" ").replace(/\s+/g, " ").trim();
}
const texts = (root, selector) => Array.from(root.querySelectorAll(selector)).map(words);
// A <details> opened or closed as a click on its summary does
function setOpen(details, open) {
    details.open = open;
    details.dispatchEvent(new Event("toggle"));
}

beforeAll(() => { core.install(window); });

describe("the Performance page", () => {
    test("a page without the view's body is left alone", () => {
        document.body.innerHTML = '<div id="tweakui-performance"></div>';
        expect(performancePage.start(document, window, jest.fn())).toBeNull();
    });

    test("it asks the plugin's API once on opening and shows the verdicts with their level", async () => {
        const {root, fetchFn} = await started([json(report())]);
        expect(fetchFn).toHaveBeenCalledWith("/api/plugins/tweakui/performance", {credentials: "same-origin"});
        expect(Array.from(root.querySelectorAll(".tweakui-performance-verdicts li")).map(li => li.dataset.level)).toEqual(["warning", "success"]);
        expect(root.querySelector('.tweakui-performance-verdicts li[data-level="warning"] i').className).toContain("text-warning");
        expect(texts(root, ".tweakui-performance-verdicts li")[0]).toBe("spare is not answering.");
    });

    test("an online node's card shows its engine, cores, memory with its share used and a graph, queue, max photos and what it suits", async () => {
        const {root} = await started([json(report())]);
        const card = root.querySelector('[data-node="1"]');
        expect(card.querySelector(".label").textContent).toBe("Online");
        expect(texts(card, "tr")).toEqual(["Engine ODX 3.8.5 (API 2.4.0)", "CPU Cores 20", "Memory 48 GB free of 64 GB \u00b7 25% used",
            "Queue 0 tasks (1 at a time)", "Max Photos No limit", "Suits About 1,500 photos per task"]);
        expect(card.querySelector("[data-memory] .tweakui-performance-graph").getAttribute("data-graph")).toBe("node:1");
    });

    test("a node that does not answer is marked and shows when WebODM last saw it", async () => {
        const {root} = await started([json(report())]);
        const card = root.querySelector('[data-node="2"]');
        expect(card.querySelector(".label").textContent).toBe("Not Answering");
        expect(texts(card, "th")).toEqual(["Engine", "Last Seen"]);
    });

    test("what a node suits reads as more than the table or too little at its ends", () => {
        const div = document.createElement("div");
        div.innerHTML = performancePage.nodeHtml(node({suits_images: null, total_memory: 512 * GB}));
        expect(div.textContent).toContain("More than 5,000 photos per task");
        div.innerHTML = performancePage.nodeHtml(node({suits_images: 0, total_memory: 2 * GB, max_images: 2000, queue: 1}));
        expect(div.querySelector(".text-danger").textContent).toBe("Under 40 photos per task");
        expect(div.textContent).toContain("2,000");
        expect(div.textContent).toContain("1 task (1 at a time)");
    });

    test("the server's free disk space gets a bar and its memory a graph, each coloured as they fill", async () => {
        const {root} = await started([json(report())]);
        const server = root.querySelector("[data-server]");
        expect(texts(server, "tr")).toEqual(["Disk 100 GB free of 1000 GB", "Memory 2 GB free of 64 GB \u00b7 97% used"]);
        expect(Array.from(server.querySelectorAll(".progress-bar")).map(b => b.className.replace("progress-bar progress-bar-", "")))
            .toEqual(["warning"]);
        expect(server.querySelector("[data-used]").className).toBe("text-danger");
        expect(server.querySelector(".tweakui-performance-graph").getAttribute("data-graph")).toBe("memory");
    });

    test("recent tasks link to their map and show photos, time, time per photo and the node, with a menu at the row's end", async () => {
        const {root} = await started([json(report())]);
        const rows = root.querySelectorAll(".tweakui-performance-table tbody tr[data-task]");
        expect(texts(root, ".tweakui-performance-table thead th")).toEqual(["Task", "Created", "Photos", "Time", "Per Photo", "Node", "Actions"]);
        expect(rows[0].querySelector("a").getAttribute("href")).toBe("/map/project/3/task/t1/");
        expect(texts(rows[0], "td").slice(2, 6)).toEqual(["220", "13m 44s", "3.8s", "node-odx-1"]);
        expect(rows[0].lastElementChild.querySelector("[data-act=menu] .fa-ellipsis-h")).not.toBeNull();
        // The slowest step is in the task's Details row
        expect(texts(root, "#tweakui-performance-details-t1 .tweakui-performance-figures > div")).toEqual(["Slowest SfM Step Reconstruction 1m 42s"]);
        // Another user's (an admin's view), with no name, time or stats
        expect(words(rows[1].querySelector("td a"))).toBe("Task of 2026-11-06");
        expect(words(rows[1].querySelector("td .tweakui-performance-task-buttons + .text-muted"))).toBe("Flights of pat");
        expect(texts(rows[1], "td").slice(3, 5)).toEqual(["", ""]);
        expect(words(root.querySelector("#tweakui-performance-details-t2"))).toBe("Its report gives no more figures.");
        expect(texts(root, ".tweakui-performance-recent > p.text-muted")[0])
            .toBe("The last 2 finished tasks of yours (completed, failed or canceled), newest first.");
    });

    test("an admin's list says it holds the server's tasks, and no tasks says so", async () => {
        let {root} = await started([json(report({admin: true}))]);
        expect(root.textContent).toContain("The last 2 finished tasks on this server (completed, failed or canceled), newest first.");
        ({root} = await started([json(report({tasks: [], nodes: []}))]));
        expect(root.textContent).toContain("No finished tasks yet.");
        expect(root.textContent).toContain("No processing node is available to you.");
    });

    // A task with what its report and log say: 208 of 220 photos placed, two reconstructions, GPS error, no GPU
    function reported(id, extra) {
        return task(id, Object.assign({status: "completed", photos_given: 220, photos_reconstructed: 208, area: 384.7,
            reconstructions: 2, position_error: {kind: "gps", meters: 0.0236}, gpu: false, notes: [], other: [], more: 0}, extra));
    }
    const cells = row => texts(row, "td").slice(2, 6);
    const figures = (root, id) => texts(root, "#tweakui-performance-details-" + id + " .tweakui-performance-figures > div");

    test("recent tasks show the photos placed of those given; area, reconstructions, position error and GPU are in Details", async () => {
        const {root} = await started([json(report({tasks: [reported("t1"), reported("t2", {photos_reconstructed: 220,
            reconstructions: 1, position_error: {kind: "gcp", meters: 1.234}, gpu: true, area: 25000})]}))]);
        const rows = root.querySelectorAll(".tweakui-performance-table tbody tr[data-task]");
        expect(cells(rows[0])).toEqual(["208 of 220", "13m 44s", "3.8s", "node-odx-1"]);
        expect(cells(rows[1])[0]).toBe("220 of 220");
        expect(figures(root, "t1")).toEqual(["Slowest SfM Step Reconstruction 1m 42s", "Area 385 m\u00b2", "Reconstructions 2",
            "Position Error 2.4 cm GPS", "GPU No"]);
        expect(figures(root, "t2").slice(1)).toEqual(["Area 2.50 ha", "Reconstructions 1", "Position Error 1.23 m GCP", "GPU Yes"]);
        // Each figure says what it means in its title
        expect(root.querySelector("#tweakui-performance-details-t1 dt[title]").title).toMatch(/^Of the structure-from-motion steps/);
        // Fewer photos placed than given, and more than one reconstruction, in the warning colour, with the warning icon
        const details = root.querySelector("#tweakui-performance-details-t1");
        expect(rows[0].querySelectorAll("td .text-warning i.fa-exclamation-triangle").length).toBe(1);
        expect(details.querySelectorAll("dd .text-warning i.fa-exclamation-triangle").length).toBe(1);
        expect(rows[1].querySelectorAll("td .text-warning").length).toBe(0);
        expect(root.querySelectorAll("#tweakui-performance-details-t2 .text-warning").length).toBe(0);
        // At phone width the wide columns hide; their figures come under the task's name
        expect(words(rows[0].querySelector(".tweakui-performance-detail"))).toMatch(/ · node-odx-1$/);
    });

    test("areas and errors follow WebODM's unit system, and are redrawn when it changes", async () => {
        expect([performancePage.formatArea(12000, "metric"), performancePage.formatArea(50000, "imperial"),
            performancePage.formatArea(100, "imperialUS")]).toEqual(["1.20 ha", "12.36 ac", "1,076 ft\u00b2"]);
        expect([performancePage.formatLength(1.5, "metric"), performancePage.formatLength(0.5, "imperial"),
            performancePage.formatLength(0.2, "imperial"), performancePage.formatLength(null, "metric")])
            .toEqual(["1.50 m", "1.64 ft", "7.9 in", ""]);
        window.localStorage.setItem("unit_system", "imperial");
        try {
            const {root} = await started([json(report({tasks: [reported("t1")]}))]);
            expect(figures(root, "t1").slice(1, 4)).toEqual(["Area 4,141 ft\u00b2", "Reconstructions 2", "Position Error 0.9 in GPS"]);
            window.localStorage.setItem("unit_system", "metric");
            document.dispatchEvent(new Event("onUnitSystemChanged"));
            expect(figures(root, "t1").slice(1, 4)).toEqual(["Area 385 m\u00b2", "Reconstructions 2", "Position Error 2.4 cm GPS"]);
        } finally {
            window.localStorage.removeItem("unit_system");
        }
    });

    test("failed and canceled tasks say so, a failure with its error and its notes open", async () => {
        const failed = reported("t1", {status: "failed", error: "Process exited with code 1", seconds_per_image: null,
            notes: [{key: "out_of_memory", level: "danger", text: "Processing ran out of memory and stopped.", line: "[ERROR] Whoops! You ran out of memory!"}]});
        const {root} = await started([json(report({tasks: [failed, reported("t2", {status: "canceled"})]}))]);
        const failedRow = root.querySelector('tr[data-task="t1"]');
        expect(words(failedRow.querySelector("[data-status=failed]"))).toBe("Failed: Process exited with code 1");
        expect(words(root.querySelector('tr[data-task="t2"] [data-status=canceled]'))).toBe("Canceled");
        const notes = root.querySelector("#tweakui-performance-details-t1");
        expect(notes.hidden).toBe(false);
        expect(failedRow.querySelector("[data-act=details]").getAttribute("aria-expanded")).toBe("true");
        expect(failedRow.querySelector("[data-act=details] .fa").className).toContain("text-danger");
        expect(words(notes.querySelector("[data-note=out_of_memory]")))
            .toBe("Processing ran out of memory and stopped. [ERROR] Whoops! You ran out of memory!");
        // The canceled task has no notes: a plain Details button, its row closed
        expect(words(root.querySelector('tr[data-task="t2"] [data-act=details]'))).toBe("Details");
        expect(root.querySelector('tr[data-task="t2"] [data-act=details] .fa')).toBeNull();
        expect(root.querySelector("#tweakui-performance-details-t2").hidden).toBe(true);
    });

    test("a task's Details button opens its figures and notes, with the log's other messages in a list that opens", async () => {
        const t = reported("t1", {
            notes: [{key: "reconstructions", level: "warning", text: "The photos made 2 separate reconstructions.", line: "[WARNING] Multiple reconstructions detected (2)"},
                {key: "left_out", level: "warning", text: "12 of 220 photos were left out.", line: ""}],
            other: [{text: "[WARNING] Shots are aligned on a single-line", count: 3}, {text: "[ERROR] <b>odd</b>", count: 1}], more: 4});
        const {root} = await started([json(report({tasks: [t, reported("t2", {other: [{text: "[WARNING] x", count: 1}]})]}))]);
        const button = root.querySelector('tr[data-task="t1"] [data-act=details]'), row = root.querySelector("#tweakui-performance-details-t1");
        expect([words(button), button.title]).toEqual(["Details (2)", "2 notes from its log"]);
        expect(button.querySelector(".fa").className).toContain("text-warning");
        expect(row.hidden).toBe(true);
        button.click();
        expect([row.hidden, button.getAttribute("aria-expanded")]).toEqual([false, "true"]);
        // The figures above the notes
        expect(row.querySelector("td").firstElementChild.className).toBe("tweakui-performance-figures");
        expect(texts(row, ".tweakui-performance-notes > li")).toEqual([
            "The photos made 2 separate reconstructions. [WARNING] Multiple reconstructions detected (2)", "12 of 220 photos were left out."]);
        const other = row.querySelector("details.tweakui-performance-other");
        expect([other.open, words(other.querySelector("summary"))]).toEqual([false, "Other Messages (6)"]);
        expect(texts(other, "li")).toEqual(["[WARNING] Shots are aligned on a single-line (3 times)", "[ERROR] <b>odd</b>", "4 more messages not shown."]);
        expect(other.querySelector("b")).toBeNull();
        button.click();
        expect(row.hidden).toBe(true);
        // Only other messages: a plain Details button
        expect(words(root.querySelector('tr[data-task="t2"] [data-act=details]'))).toBe("Details");
    });

    test("the photos left out are listed under their note: links that open them, a thumbnail on hover, and Copy Names", async () => {
        const photos = [{name: "DJI_0007_T.JPG", reason: "no_features"}, {name: "a b&c.tif", reason: "no_gps"}, {name: "DJI_0051_T.JPG", reason: null}];
        const t = reported("t1", {notes: [{key: "left_out", level: "warning", text: "4 of 220 photos were left out.", line: "", photos, more: 1}]});
        const {root} = await started([json(report({tasks: [t]}))]);
        root.querySelector("[data-act=details]").click();
        const list = root.querySelector("[data-note=left_out] details.tweakui-performance-photos");
        expect([list.open, words(list.querySelector("summary"))]).toEqual([false, "Photos Left Out (4)"]);
        expect(texts(list, "li")).toEqual(["DJI_0007_T.JPG No features Remove Photo", "a b&c.tif No GPS Remove Photo", "DJI_0051_T.JPG Remove Photo",
            "1 more photo not shown."]);
        const links = list.querySelectorAll("a");
        expect([links[1].getAttribute("href"), links[1].target, links[1].rel])
            .toEqual(["/api/projects/3/tasks/t1/images/thumbnail/a%20b%26c.tif?size=2048", "_blank", "noopener"]);
        // Hovering a name shows its thumbnail in one box over the page; leaving it hides it
        links[0].dispatchEvent(new MouseEvent("mouseover", {bubbles: true}));
        const thumb = root.querySelector(".tweakui-performance-thumb");
        expect([thumb.hidden, thumb.querySelector("img").getAttribute("src")]).toEqual([false, "/api/projects/3/tasks/t1/images/thumbnail/DJI_0007_T.JPG?size=256"]);
        links[0].dispatchEvent(new MouseEvent("mouseout", {bubbles: true}));
        expect(thumb.hidden).toBe(true);
        links[1].dispatchEvent(new FocusEvent("focusin", {bubbles: true}));
        expect([thumb.hidden, thumb.querySelector("img").getAttribute("src")]).toEqual([false, "/api/projects/3/tasks/t1/images/thumbnail/a%20b%26c.tif?size=256"]);
        expect(root.querySelectorAll(".tweakui-performance-thumb")).toHaveLength(1);
        // Copy Names: a line each
        const writeText = jest.fn(() => Promise.resolve());
        Object.defineProperty(window.navigator, "clipboard", {value: {writeText}, configurable: true});
        list.querySelector("[data-act=copy-names]").click();
        await flush();
        expect(writeText).toHaveBeenCalledWith("DJI_0007_T.JPG\na b&c.tif\nDJI_0051_T.JPG");
        expect(list.querySelector("[data-act=copy-names] i").className).toBe("fa fa-check");
        delete window.navigator.clipboard;
    });

    // The page with one task whose photos left out are a.JPG, b.JPG and c.JPG; removal answers with removeAnswer
    async function leftOutPage(removeAnswer) {
        const photos = [{name: "a.JPG", reason: "no_features"}, {name: "b.JPG", reason: null}, {name: "c.JPG", reason: null}];
        const t = reported("t1", {notes: [{key: "left_out", level: "warning", text: "3 of 220 photos were left out.", line: "", photos, more: 0}]});
        const root = page();
        const fetchFn = jest.fn(url => /remove-photos$/.test(url) ? removeAnswer() : url.indexOf("performance/live") >= 0 ?
            json({}) : json(report({tasks: [t]})));
        const view = performancePage.start(document, window, fetchFn);
        views.push(view);
        await view.loaded;
        root.querySelector("[data-act=details]").click();
        return {root, fetchFn, list: () => root.querySelector("[data-note=left_out] details.tweakui-performance-photos")};
    }
    const removeCalls = fetchFn => fetchFn.mock.calls.filter(c => /remove-photos$/.test(c[0]));

    test("Remove Photo asks first, then deletes that photo through the plugin's API and lists the rest, saying to Restart", async () => {
        const confirm = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
        const {fetchFn, list} = await leftOutPage(() => json({removed: ["b.JPG"], failed: [], images: 219}));
        list().querySelectorAll("[data-act=remove-photo]")[1].click();
        expect(confirm.mock.calls[0][0]).toMatch(/^Remove b\.JPG from "Task t1"\?\n\nIt is deleted from the task for good/);
        expect(removeCalls(fetchFn)).toHaveLength(0);
        list().querySelectorAll("[data-act=remove-photo]")[1].click();
        await flush();
        await flush();
        const [url, options] = removeCalls(fetchFn)[0];
        expect([url, options.method, JSON.parse(options.body)]).toEqual(["/api/plugins/tweakui/performance/3/t1/remove-photos", "POST", {names: ["b.JPG"]}]);
        expect(options.headers["X-CSRFToken"]).toBeDefined();
        expect(list().open).toBe(true);
        expect(words(list().querySelector("summary"))).toBe("Photos Left Out (2)");
        expect(texts(list(), "li").map(x => x.split(" ")[0])).toEqual(["a.JPG", "c.JPG"]);
        expect(words(list().querySelector(".tweakui-performance-removed"))).toBe("1 photo removed from the task. Restart the task to process it without it.");
        confirm.mockRestore();
    });

    test("Remove Photos From Task removes every listed photo, and a refusal is shown with the list kept", async () => {
        const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
        const answers = [json({detail: "Only a completed task that WebODM isn't working on can have photos removed."}, false, 409),
            json({removed: ["a.JPG", "b.JPG", "c.JPG"], failed: [], images: 217})];
        const {fetchFn, list} = await leftOutPage(() => answers.shift());
        list().querySelector("[data-act=remove-photos]").click();
        expect(confirm.mock.calls[0][0]).toMatch(/^Remove these 3 photos from "Task t1"\?\n\nThey are deleted/);
        await flush();
        await flush();
        expect(words(list().querySelector(".tweakui-performance-remove-status"))).toBe("Only a completed task that WebODM isn't working on can have photos removed.");
        expect(list().querySelectorAll("li")).toHaveLength(3);
        expect(list().querySelector("[data-act=remove-photos]").disabled).toBe(false);
        list().querySelector("[data-act=remove-photos]").click();
        await flush();
        await flush();
        expect(JSON.parse(removeCalls(fetchFn)[1][1].body)).toEqual({names: ["a.JPG", "b.JPG", "c.JPG"]});
        expect(list().querySelectorAll("li, [data-act=remove-photos], [data-act=copy-names]")).toHaveLength(0);
        expect(words(list().querySelector(".tweakui-performance-removed"))).toBe("3 photos removed from the task. Restart the task to process it without them.");
        confirm.mockRestore();
    });

    // The page with tasks t1 (restartable, with a report) and t2 (neither); WebODM's API answers with api(url, options)
    async function actionsPage(api) {
        const root = page();
        const tasks = [reported("t1", {name: "Field: north/east", can_restart: true, report: true}), reported("t2", {can_restart: false, report: false})];
        const fetchFn = jest.fn((url, options) => url.indexOf("/api/projects/") === 0 ? api(url, options || {}) :
            url.indexOf("performance/live") >= 0 ? json({}) : json(report({tasks})));
        const view = performancePage.start(document, window, fetchFn);
        views.push(view);
        await view.loaded;
        const row = id => root.querySelector('tr[data-task="' + id + '"]');
        return {root, fetchFn, row, menu: id => row(id).querySelector(".tweakui-row-menu")};
    }

    test("each task's \"•••\" menu has its log, and Restart and the report only where the task offers them", async () => {
        const {menu} = await actionsPage(() => json({}));
        const items = id => Array.from(menu(id).querySelectorAll(".dropdown-menu a")).map(a => [words(a), a.getAttribute("href"),
            a.getAttribute("download"), a.getAttribute("target")]);
        expect(items("t1")).toEqual([
            ["Download Report", "/api/projects/3/tasks/t1/download/report.pdf", "", null],
            ["Download Task Logs", "/api/projects/3/tasks/t1/output/?f=raw", "Field_ north_east.txt", null],
            ["Restart From Load Dataset", "#", null, null],
            ["View Report", "/api/projects/3/tasks/t1/download/report.pdf?inline=1", null, "_blank"]]);
        expect(items("t2").map(i => i[0])).toEqual(["Download Task Logs"]);
    });

    test("the \"•••\" button opens its menu, and a click elsewhere or Escape closes it", async () => {
        const {menu, root} = await actionsPage(() => json({}));
        const toggle = menu("t1").querySelector("[data-act=menu]");
        toggle.click();
        expect([menu("t1").classList.contains("open"), toggle.getAttribute("aria-expanded")]).toEqual([true, "true"]);
        expect(words(document.activeElement)).toBe("Download Report");
        menu("t2").querySelector("[data-act=menu]").click();
        expect([menu("t1").classList.contains("open"), menu("t2").classList.contains("open")]).toEqual([false, true]);
        document.body.click();
        expect(menu("t2").classList.contains("open")).toBe(false);
        toggle.click();
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true}));
        expect(words(document.activeElement)).toBe("Download Task Logs");
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", bubbles: true}));
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowUp", bubbles: true}));
        expect(words(document.activeElement)).toBe("View Report");
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
        expect([menu("t1").classList.contains("open"), document.activeElement]).toEqual([false, toggle]);
        expect(root.querySelector(".tweakui-row-menu.open")).toBeNull();
    });

    test("an open \"•••\" menu follows its button as the page scrolls, and closes once the button leaves the window", async () => {
        const {menu} = await actionsPage(() => json({}));
        const toggle = menu("t1").querySelector("[data-act=menu]"), list = menu("t1").querySelector(".dropdown-menu");
        let top = 100;
        toggle.getBoundingClientRect = () => ({top, bottom: top + 22, left: 40, right: 110, width: 70, height: 22});
        toggle.click();
        // Its right edge under the button's (jsdom gives the list no width)
        expect([list.style.top, list.style.left]).toEqual(["124px", "110px"]);
        top = 300;
        window.dispatchEvent(new Event("scroll"));
        expect([menu("t1").classList.contains("open"), list.style.top]).toEqual([true, "324px"]);
        top = window.innerHeight + 50;
        window.dispatchEvent(new Event("scroll"));
        expect(menu("t1").classList.contains("open")).toBe(false);
    });

    test("Restart From Load Dataset asks first, then sets rerun-from to dataset and restarts as WebODM's Restart does", async () => {
        const confirm = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
        const {fetchFn, row} = await actionsPage((url, options) => json(options.method === "GET" ?
            {can_rerun_from: ["", "dataset", "split"], options: [{name: "dsm", value: true}, {name: "rerun-from", value: "odm_meshing"}]} : {success: true}));
        const calls = () => fetchFn.mock.calls.filter(c => c[0].indexOf("/api/projects/") === 0);
        row("t1").querySelector("[data-act=restart]").click();
        expect(confirm.mock.calls[0][0]).toBe("Restart this task from Load Dataset? Its results are replaced when it finishes.");
        expect(calls()).toHaveLength(0);
        row("t1").querySelector("[data-act=restart]").click();
        expect(words(row("t1").querySelector(".tweakui-performance-action-status"))).toBe("Restarting...");
        for (let i = 0; i < 6; i++) await flush();
        expect(calls().map(c => [c[0], c[1].method])).toEqual([["/api/projects/3/tasks/t1/", "GET"],
            ["/api/projects/3/tasks/t1/", "PATCH"], ["/api/projects/3/tasks/t1/restart/", "POST"]]);
        expect(JSON.parse(calls()[1][1].body)).toEqual({options: [{name: "dsm", value: true}, {name: "rerun-from", value: "dataset"}]});
        expect(calls()[2][1].headers["X-CSRFToken"]).toBeDefined();
        expect(words(row("t1").querySelector(".tweakui-performance-action-status"))).toBe("Restarting: it leaves this list while it runs.");
        expect(row("t1").querySelector("[data-act=menu]").disabled).toBe(true);
        confirm.mockRestore();
    });

    test("a node without rerun-from restarts from the start, and a refused restart says so", async () => {
        const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
        const {fetchFn, row} = await actionsPage((url, options) => options.method === "GET" ?
            json({can_rerun_from: [], options: [{name: "rerun-from", value: "dataset"}]}) :
            options.method === "POST" ? json({error: "nope"}, false, 403) : json({}));
        row("t1").querySelector("[data-act=restart]").click();
        for (let i = 0; i < 6; i++) await flush();
        const patch = fetchFn.mock.calls.filter(c => c[1] && c[1].method === "PATCH")[0];
        expect(JSON.parse(patch[1].body)).toEqual({options: [], uuid: ""});
        const said = row("t1").querySelector(".tweakui-performance-action-status");
        expect([words(said), said.classList.contains("text-danger")]).toEqual(["Could not restart the task.", true]);
        expect(row("t1").querySelector("[data-act=menu]").disabled).toBe(false);
        confirm.mockRestore();
    });

    test("General Assessment holds the verdicts, Recent Task History's problems and the trend, its edge in the worst line's colour", async () => {
        const failed = reported("t1", {status: "failed", notes: [{key: "out_of_memory", level: "danger", text: "x", line: ""}]});
        const leftOut = reported("t2", {notes: [{key: "left_out", level: "warning", text: "y", line: "", photos: [], more: 0}]});
        const trend = {recent: 2, earlier: 4, change: -0.5, same: false};
        const {root} = await started([json(report({tasks: [failed, leftOut, reported("t3")], trend}))]);
        const card = root.querySelector(".tweakui-performance-body > section.tweakui-performance-assessment");
        expect(card.querySelector("h4").textContent).toBe("General Assessment");
        expect(card.nextElementSibling.textContent.trim()).toBe("Processing Nodes");
        expect(Array.from(card.querySelectorAll("li")).map(li => li.dataset.level)).toEqual(["warning", "success", "warning", "info"]);
        expect(card.querySelector("[data-summary]").textContent.trim())
            .toBe("Of your last 3 tasks, 1 failed (1 ran out of memory) and 1 left photos out. See their Details in Recent Task History.");
        expect(card.querySelector("[data-summary] a").getAttribute("href")).toBe("#tweakui-performance-recent");
        expect(root.querySelector("#tweakui-performance-recent").textContent).toBe("Recent Task History");
        expect(card.querySelector("li.tweakui-performance-trend").textContent).toMatch(/50% less time per photo/);
        expect(root.querySelectorAll(".tweakui-performance-recent .tweakui-performance-trend")).toHaveLength(0);
        expect([card.dataset.level, card.querySelector(".tweakui-performance-assessment-edge").className]).toEqual(["warning", "tweakui-performance-assessment-edge text-warning"]);
    });

    test("Recent Task History's problems are summed up only when there are some, and its edge is green when all is well", () => {
        const ok = report({tasks: [task("t1", {status: "completed", notes: []})], verdicts: [{level: "success", text: "fine"}]});
        expect(performancePage.tasksSummary(ok)).toBeNull();
        const div = document.createElement("div");
        div.innerHTML = performancePage.assessmentHtml(ok);
        expect([div.firstChild.dataset.level, div.querySelectorAll("li").length]).toEqual(["success", 1]);
        const left = task("t1", {notes: [{key: "left_out"}]}), left2 = task("t2", {notes: [{key: "left_out"}]});
        expect(performancePage.tasksSummary(report({admin: true, tasks: [left, left2]})))
            .toEqual({level: "info", text: "Of the last 2 tasks on this server, 2 left photos out."});
        expect(performancePage.tasksSummary(report({tasks: [task("t1", {status: "failed"})]})))
            .toEqual({level: "warning", text: "Your last task failed."});
        expect(performancePage.assessmentHtml(report({tasks: [], verdicts: [], trend: null}))).toBe("");
    });

    test("the trend reads as a sentence: faster, slower or about the same", async () => {
        expect(performancePage.trendText(null)).toBe("");
        expect(performancePage.trendText({recent: 2, earlier: 4, change: -0.5, same: false}))
            .toMatch(/^Recent tasks took 50% less time per photo than earlier ones \(2\.0s against 4\.0s\)/);
        expect(performancePage.trendText({recent: 4, earlier: 2, change: 1, same: false})).toMatch(/100% more/);
        expect(performancePage.trendText({recent: 2.1, earlier: 2, change: 0.05, same: true}))
            .toBe("Recent tasks took about as long per photo as earlier ones (2.1s against 2.0s).");
        const {root} = await started([json(report({trend: {recent: 2, earlier: 4, change: -0.5, same: false}}))]);
        expect(root.querySelector(".tweakui-performance-trend").textContent).toMatch(/50% less/);
    });

    test("the readings are kept for the tab over a reload, and the counters only when the reload was quick", async () => {
        const first = await started([json(report({server: Object.assign(report().server, {cpu: {total: [100, 1000]}})}))]);
        first.view.state.history = {cpu: [[Date.now() - 60000, 0.123456], [Date.now() - 31 * 60000, 0.5]], memory: [[Date.now() - 1000, 0.9]]};
        window.dispatchEvent(new Event("pagehide"));
        const saved = JSON.parse(window.sessionStorage.getItem("tweakui.performance.readings"));
        expect(saved.history.cpu[0][1]).toBe(0.1235);
        expect(saved.cpu).toEqual({total: [100, 1000]});
        first.view.stop();
        // The page again: the readings back (the one older than 30 minutes dropped), and the saved counters give a load at once
        const again = await started([json(report({server: Object.assign(report().server, {cpu: {total: [400, 2000]}})}))]);
        expect(again.view.state.history.cpu.map(p => p[1])).toEqual([0.1235, 0.3]);
        expect(again.view.state.history.memory[0][1]).toBe(0.9);
        expect(again.view.state.load).toEqual({total: 0.3});
    });

    test("saved readings are read back only as packed, old counters are dropped, and storage that fails starts empty", async () => {
        const now = 10 * 60000;
        expect(performancePage.unpackReadings(null, now, 15000)).toBeNull();
        expect(performancePage.unpackReadings({at: "x", history: {}}, now, 15000)).toBeNull();
        expect(performancePage.unpackReadings({at: now - 1000, history: {cpu: [[now - 5000, 0.5], ["bad", 1], [now + 60000, 0.2]], odd: "no"},
            cpu: {total: [1, 2]}, io: {time: 1, drives: []}}, now, 15000))
            .toEqual({history: {cpu: [[now - 5000, 0.5]]}, cpu: {total: [1, 2]}, io: {time: 1, drives: []}});
        // Saved a minute ago: the readings, but no counters (a load would span the time away)
        expect(performancePage.unpackReadings({at: now - 60000, history: {}, cpu: {total: [1, 2]}}, now, 15000))
            .toEqual({history: {}, cpu: null, io: null});
        window.sessionStorage.setItem("tweakui.performance.readings", "{not json");
        const broken = await started([json(report())]);
        expect(broken.view.state.history.cpu).toBeUndefined();
        broken.view.stop();
        const getItem = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
        const setItem = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
        const blocked = await started([json(report())]);
        window.dispatchEvent(new Event("pagehide"));
        expect(blocked.view.state.report).not.toBeNull();
        getItem.mockRestore();
        setItem.mockRestore();
    });

    test("the page's controls sit beside its heading, the sliders in a popover, and stay put as the page redraws", async () => {
        const {root, view} = await started([json(report()), json(report())]);
        const parts = Array.from(root.children).map(c => c.className);
        expect(parts).toEqual(["tweakui-performance-head", "tweakui-performance-body", "tweakui-performance-recent"]);
        // The graphs' window, said once in the bar
        expect(root.querySelector(".tweakui-performance-window").textContent).toBe("Graphs: last 5 min");
        // The gear opens the popover with the sliders; Escape or a click elsewhere closes it
        const gear = root.querySelector("[data-act=settings]"), popover = document.getElementById("tweakui-performance-settings");
        expect(popover.hidden).toBe(true);
        gear.click();
        expect([popover.hidden, gear.getAttribute("aria-expanded"), document.activeElement.className]).toEqual([false, "true", "tweakui-performance-every-slider"]);
        popover.querySelector("input").click();
        expect(popover.hidden).toBe(false);
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
        expect([popover.hidden, gear.getAttribute("aria-expanded"), document.activeElement]).toEqual([true, "false", gear]);
        gear.click();
        document.body.click();
        expect(popover.hidden).toBe(true);
        gear.click();
        gear.click();
        expect(popover.hidden).toBe(true);
        expect(root.querySelector(".tweakui-performance-body [data-server]")).not.toBeNull();
        expect(root.querySelector(".tweakui-performance-recent h4").textContent).toBe("Recent Task History");
        const slider = root.querySelector(".tweakui-performance-every-slider");
        await view.load();
        expect(root.querySelector(".tweakui-performance-every-slider")).toBe(slider);
        expect(root.querySelectorAll(".tweakui-performance-recent .tweakui-performance-table").length).toBe(1);
    });

    test("the sections' notes are behind an info button beside their heading, and stay open over a refresh", async () => {
        const withCpu = () => json(report({server: Object.assign(report().server, {cpu: cpu([0, 0], 8), disk_io: io(100, [drive("sde", 0, 0, 0, 0, 0, 0)])})}));
        const {root, view} = await started([withCpu(), withCpu()]);
        const button = id => root.querySelector('[data-act=info][aria-controls="tweakui-performance-info-' + id + '"]');
        const panel = id => document.getElementById("tweakui-performance-info-" + id);
        expect(button("server").closest("h4").textContent.trim()).toBe("Server");
        expect([panel("server").hidden, button("server").getAttribute("aria-expanded")]).toEqual([true, "false"]);
        expect(texts(panel("server"), "p").map(t => t.split(":")[0])).toEqual(["CPU Load is the machine WebODM runs on", "Disk activity is what the system counts for each whole disk"]);
        expect(words(panel("nodes"))).toMatch(/^Memory sizing \(a node's Suits\) follows WebODM's hardware requirements/);
        expect(panel("nodes").querySelector("a").getAttribute("href")).toBe("https://docs.webodm.org/installation/#hardware-requirements");
        // No notes below the page or in the cards any more
        expect(root.querySelector("[data-server] .tweakui-performance-cpu-note, .tweakui-performance-recent .tweakui-performance-note")).toBeNull();
        button("server").click();
        expect([panel("server").hidden, button("server").getAttribute("aria-expanded")]).toEqual([false, "true"]);
        await view.load();
        expect([panel("server").hidden, panel("nodes").hidden]).toEqual([false, true]);
        button("server").click();
        expect(panel("server").hidden).toBe(true);
    });

    test("Refresh asks again, is disabled while it waits and keeps the page when it fails", async () => {
        const {root, fetchFn, view} = await started([json(report()), json(report({verdicts: []})), new Error("down")]);
        const button = root.querySelector("[data-act=refresh]");
        expect(root.querySelector(".tweakui-performance-status").textContent).toMatch(/^Updated /);
        button.click();
        expect(button.disabled).toBe(true);
        expect(root.querySelector(".tweakui-performance-status").textContent).toBe("Refreshing...");
        await flush();
        await flush();
        expect(button.disabled).toBe(false);
        expect(root.querySelectorAll(".tweakui-performance-verdicts li").length).toBe(0);
        await view.load();
        expect(fetchFn).toHaveBeenCalledTimes(3);
        expect(root.querySelector(".tweakui-performance-status").textContent).toBe("Could not refresh.");
        expect(root.querySelector("[data-node='1']")).not.toBeNull();
    });

    test("a report that can't be loaded says so", async () => {
        const {root} = await started([json({}, false, 500)]);
        expect(root.querySelector(".tweakui-performance-body .text-danger").textContent).toBe("Could not load the performance report.");
    });

    test("names from the report are escaped", async () => {
        const {root} = await started([json(report({nodes: [node({name: "<b>x</b>"})], verdicts: [{level: "success", text: "<i>y</i>"}]}))]);
        expect(root.querySelector("b")).toBeNull();
        expect(root.querySelector(".tweakui-performance-verdicts i:not(.fa)")).toBeNull();
        expect(root.textContent).toContain("<b>x</b>");
    });

    test("durations and numbers read as people write them", () => {
        expect(performancePage.formatDuration(42)).toBe("42s");
        expect(performancePage.formatDuration(802.5)).toBe("13m 23s");
        expect(performancePage.formatDuration(7500)).toBe("2h 5m");
        expect(performancePage.formatDuration(null)).toBe("");
        expect(performancePage.formatNumber(1500)).toBe("1,500");
        expect(performancePage.formatNumber(1234567)).toBe("1,234,567");
    });

    test("the CPU's busy share comes from the difference between two readings, none from one", () => {
        const a = cpu([100, 1000], 2), b = cpu([400, 2000], 2);
        expect(performancePage.cpuShares(a, b)).toEqual({total: 0.3});
        expect(performancePage.cpuShares(null, b)).toBeNull();
        expect(performancePage.cpuShares(a, cpu([100, 1000], 2))).toEqual({total: null});
    });

    test("CPU Load shows the total of all cores with its graph and the load averages, and says it is measuring before two readings", () => {
        const div = document.createElement("table");
        div.innerHTML = performancePage.cpuRows(cpu([0, 0], 128), null);
        expect(words(div)).toBe("CPU Load Measuring... Load Average 1.50, 1.25, 1.00 (1, 5 and 15 minutes)");
        div.innerHTML = performancePage.cpuRows(cpu([0, 0], 128), {total: 0.375});
        expect(div.querySelector("[data-cpu-total]").textContent).toBe("38%");
        expect(words(div)).toContain("38% of 128 cores");
        expect(div.querySelectorAll(".progress-bar")).toHaveLength(0);
        expect(div.querySelector(".tweakui-performance-graph").getAttribute("data-graph")).toBe("cpu");
        div.innerHTML = performancePage.cpuRows(cpu([0, 0], 1, null), {total: 0.5});
        expect(words(div)).not.toContain("Load Average");
        expect(words(div)).toContain("of 1 core");
        expect(performancePage.cpuRows(null, null)).toBe("");
    });

    test("CPU Load counts threads when the CPU's row says it has fewer cores than threads", () => {
        const div = document.createElement("table");
        const system = {cpu: {model: "Ryzen", cores: 10, threads: 20}};
        div.innerHTML = performancePage.cpuRows(cpu([0, 0], 20), {total: 0.5}, undefined, system);
        expect(words(div)).toContain("50% of 20 threads");
        div.innerHTML = performancePage.cpuRows(cpu([0, 0], 20), {total: 0.5}, undefined, {cpu: {cores: 20, threads: 20}});
        expect(words(div)).toContain("50% of 20 cores");
    });

    test("the server's OS and CPU: in Docker the kernel and where it runs, then the CPU's model, architecture, cores, threads and clock", () => {
        const div = document.createElement("table");
        div.innerHTML = performancePage.systemRows({
            os: {name: "Linux 6.18.33.2 (WSL2 on Windows)", detail: "Docker: Ubuntu 24.04.5 LTS", kernel: "6.18.33.2-microsoft-standard-WSL2"},
            cpu: {model: "AMD Ryzen AI 9 465", architecture: "x86_64", cores: 10, threads: 20, sockets: 1, mhz: 1996, speed: "reported"}});
        expect(words(div)).toBe("OS Linux 6.18.33.2 (WSL2 on Windows) \u00b7 Docker: Ubuntu 24.04.5 LTS CPU AMD Ryzen AI 9 465 x86_64 \u00b7 10 cores, 20 threads \u00b7 2.0 GHz");
        expect(div.textContent).toContain("2.0\u00a0GHz");
        expect(div.querySelector("span[title]").title).toBe("6.18.33.2-microsoft-standard-WSL2");
    });

    test("a CPU's clock says whether it is the maximum or the base clock, and two sockets show", () => {
        const div = document.createElement("table");
        div.innerHTML = performancePage.systemRows({os: null, cpu: {model: "Xeon", cores: 32, threads: 32, sockets: 2, mhz: 3700, speed: "max"}});
        expect(words(div)).toBe("CPU Xeon 32 cores \u00b7 2 sockets \u00b7 up to 3.7 GHz");
        div.innerHTML = performancePage.systemRows({os: {name: "Windows 11", detail: "25H2, build 26200"}, cpu: {model: "Ryzen", threads: 8, mhz: 2000, speed: "base"}});
        expect(words(div)).toContain("Windows 11 \u00b7 25H2, build 26200");
        expect(words(div)).toContain("8 cores \u00b7 2.0 GHz base");
        expect(performancePage.systemRows(null)).toBe("");
        expect(performancePage.systemRows({os: null, cpu: null})).toBe("");
    });

    test("the live figures are asked a second after the report, then every Refresh Every seconds, with the disk every 10", async () => {
        jest.useFakeTimers();
        const first = report({server: Object.assign(report().server, {cpu: cpu([0, 0], 2)})});
        const live = (busy, extra) => json(Object.assign({cpu: cpu([busy, busy * 2 + 1000], 2),
            memory: {total: 64 * GB, free: 32 * GB, used: 32 * GB}, nodes: [{id: 1, online: true, total_memory: 64 * GB, available_memory: 16 * GB}]}, extra));
        const {root, fetchFn} = await started([json(first), live(500), live(1000), live(1500), live(2000, {disk: {total: 1000 * GB, used: 500 * GB, free: 500 * GB}}), live(2500)]);
        expect(root.querySelector("[data-server]").textContent).toContain("Measuring...");
        await jest.advanceTimersByTimeAsync(1000);
        expect(fetchFn.mock.calls[1][0]).toBe("/api/plugins/tweakui/performance/live");
        expect(root.querySelector("[data-cpu-total]").textContent).toBe("25%");
        expect(root.querySelectorAll("[data-server] .progress-bar")).toHaveLength(1);
        expect(Array.from(root.querySelectorAll("[data-server] [data-graph]")).map(g => g.getAttribute("data-graph"))).toEqual(["cpu", "memory"]);
        expect(words(root.querySelector("[data-node='1'] [data-memory]"))).toBe("16 GB free of 64 GB \u00b7 75% used");
        expect(words(root.querySelector("[data-server]"))).toContain("Memory 32 GB free of 64 GB");
        await jest.advanceTimersByTimeAsync(2999);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(1);
        expect(fetchFn).toHaveBeenCalledTimes(3);
        await jest.advanceTimersByTimeAsync(6000);
        // At 1, 4, 7 and 10 seconds: the disk with the one 10 seconds after the report's
        expect(fetchFn.mock.calls.map(c => c[0]).slice(1)).toEqual(["/api/plugins/tweakui/performance/live",
            "/api/plugins/tweakui/performance/live", "/api/plugins/tweakui/performance/live",
            "/api/plugins/tweakui/performance/live?disk=1"]);
        expect(words(root.querySelector("[data-server]"))).toContain("Disk 500 GB free of 1000 GB");
        await jest.advanceTimersByTimeAsync(3000);
        expect(fetchFn.mock.calls[5][0]).toBe("/api/plugins/tweakui/performance/live");
    });

    test("an answer it can't draw is logged and the live figures go on refreshing", async () => {
        jest.useFakeTimers();
        const logged = jest.spyOn(console, "error").mockImplementation(() => {});
        const live = json({cpu: cpu([500, 2000], 2), memory: {total: 64 * GB, free: 32 * GB, used: 32 * GB}, nodes: []});
        const {fetchFn} = await started([json(report()), json(null), live]);
        await jest.advanceTimersByTimeAsync(1000);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        expect(logged).toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(3000);
        expect(fetchFn).toHaveBeenCalledTimes(3);
        logged.mockRestore();
    });

    // A process as the live figures give them
    function proc(pid, name, cpuShare, rss, extra) {
        return Object.assign({pid, name, command: "/usr/bin/" + name + " --serve", user: "odm", cpu: cpuShare, rss}, extra);
    }
    const LIVE = "/api/plugins/tweakui/performance/live";
    const liveData = extra => json(Object.assign({cpu: cpu([0, 0], 8), memory: {total: 64 * GB, free: 32 * GB, used: 32 * GB}, nodes: []}, extra));
    const adminReport = () => json(report({admin: true, server: Object.assign(report().server, {cpu: cpu([0, 0], 8)})}));

    test("Processes is for superusers only: others don't get it and the live figures never ask for processes", async () => {
        jest.useFakeTimers();
        const {root, fetchFn} = await started([json(report()), liveData()]);
        window.sessionStorage.setItem("tweakui.performance.processes", "1");
        await jest.advanceTimersByTimeAsync(7000);
        expect(root.querySelector("[data-process-view]")).toBeNull();
        expect(fetchFn.mock.calls.slice(1).every(c => c[0].indexOf("processes") < 0)).toBe(true);
    });

    test("Processes opens to Top 10 by CPU above Top 10 by Memory, asked at once and then with every refresh", async () => {
        jest.useFakeTimers();
        const first = {container: true, cpu: null, memory: [proc(7, "python3", null, 8 * GB), proc(9, "kworker", null, GB, {command: "", user: ""})]};
        const next = {container: true, cpu: [proc(12, "celery", 250, 2 * GB), proc(7, "python3", 12.5, 8 * GB)],
            memory: [proc(7, "python3", 12.5, 8 * GB), proc(12, "celery", 250, 2 * GB)]};
        const {root, fetchFn} = await started([adminReport(), liveData(), liveData({processes: first}), liveData({processes: next}), liveData()]);
        const section = root.querySelector("[data-process-view]");
        const holder = root.querySelector("[data-processes]");
        // Under the server's cards, closed at first
        expect(root.querySelector("[data-server-cards] ~ details.tweakui-performance-process-view")).toBe(section);
        expect([section.open, words(section.querySelector("summary"))]).toEqual([false, "Processes"]);
        await jest.advanceTimersByTimeAsync(1000);
        expect(fetchFn.mock.calls[1][0]).toBe(LIVE);
        setOpen(section, true);
        expect(words(holder)).toBe("Loading...");
        expect(window.sessionStorage.getItem("tweakui.performance.processes")).toBe("1");
        await jest.advanceTimersByTimeAsync(0);
        expect(fetchFn.mock.calls[2][0]).toBe(LIVE + "?processes=1");
        // The first reading: memory only, CPU from the next; what is listed is said in Docker
        expect(texts(holder, "h5")).toEqual(["Top 10 by CPU", "Top 10 by Memory"]);
        expect(words(holder)).toContain("In Docker that is its own container");
        expect(words(holder)).toContain("Measuring: CPU use shows from the next refresh.");
        expect(holder.querySelector("[data-processes-by=cpu]")).toBeNull();
        expect(texts(holder, "[data-processes-by=memory] th")).toEqual(["PID", "Command", "Command Line", "User", "CPU", "Memory"]);
        expect(texts(holder, "[data-processes-by=memory] tbody tr")).toEqual([
            "7 python3 /usr/bin/python3 --serve odm Measuring... 8 GB \u00b7 12.5%",
            "9 kworker Not readable Measuring... 1 GB \u00b7 1.6%"]);
        await jest.advanceTimersByTimeAsync(3000);
        expect(fetchFn.mock.calls[3][0]).toBe(LIVE + "?processes=1");
        const cpuRowsShown = holder.querySelectorAll("[data-processes-by=cpu] tbody tr");
        expect(Array.from(cpuRowsShown).map(r => r.getAttribute("data-pid"))).toEqual(["12", "7"]);
        expect(words(cpuRowsShown[0])).toBe("12 celery /usr/bin/celery --serve odm 250.0% 2 GB \u00b7 3.1%");
        // CPU of one core, of all cores in its title; the command line whole in its title
        expect(cpuRowsShown[0].querySelector("td:nth-child(5) span").title).toBe("31.3% of all 8 cores");
        expect(cpuRowsShown[0].querySelector("code").title).toBe("");
        // CPU and Memory left-aligned, PID right-aligned
        expect(Array.from(holder.querySelectorAll("[data-processes-by=cpu] th")).map(th => th.classList.contains("tweakui-performance-number")))
            .toEqual([true, false, false, false, false, false]);
        expect(Array.from(cpuRowsShown[0].cells).map(td => td.classList.contains("tweakui-performance-number")))
            .toEqual([true, false, false, false, false, false]);
        // Copy Command Line in front of the command line
        expect(cpuRowsShown[0].querySelector(".tweakui-performance-command-cell").firstElementChild.getAttribute("data-act")).toBe("copy-command");
        const writeText = jest.fn(() => Promise.resolve());
        Object.defineProperty(window.navigator, "clipboard", {value: {writeText}, configurable: true});
        cpuRowsShown[0].querySelector("[data-act=copy-command]").click();
        await jest.advanceTimersByTimeAsync(0);
        expect(writeText).toHaveBeenCalledWith("/usr/bin/celery --serve");
        delete window.navigator.clipboard;
        // Closed: no longer asked
        setOpen(section, false);
        expect([words(holder), window.sessionStorage.getItem("tweakui.performance.processes")]).toEqual(["", "0"]);
        await jest.advanceTimersByTimeAsync(3000);
        expect(fetchFn.mock.calls[4][0]).toBe(LIVE);
    });

    test("Processes' tables are outlined, and a command line wraps, shows 512 characters and is copied whole", async () => {
        jest.useFakeTimers();
        window.sessionStorage.setItem("tweakui.performance.processes", "1");
        const long = "/usr/bin/java " + "-Dsetting=value ".repeat(60);
        const processes = {container: false, cpu: [proc(3, "java", 99, GB, {command: long})], memory: [proc(3, "java", 99, GB, {command: long})]};
        const {root} = await started([adminReport(), liveData({processes})]);
        await jest.advanceTimersByTimeAsync(1000);
        const table = root.querySelector("[data-processes-by=cpu]");
        expect(["table-bordered", "theme-border"].every(c => table.classList.contains(c))).toBe(true);
        expect(root.querySelector("[data-processes]").textContent).not.toContain("In Docker");
        const code = table.querySelector("code");
        expect(long.length).toBeGreaterThan(512);
        expect([code.textContent, code.title]).toEqual([long.slice(0, 512) + "\u2026", long]);
        const writeText = jest.fn(() => Promise.resolve());
        Object.defineProperty(window.navigator, "clipboard", {value: {writeText}, configurable: true});
        table.querySelector("[data-act=copy-command]").click();
        await jest.advanceTimersByTimeAsync(0);
        expect(writeText).toHaveBeenCalledWith(long);
        delete window.navigator.clipboard;
    });

    test("dragging a column's edge resizes it in both tables, kept for the tab; arrow keys move it, a double-click resets it", async () => {
        jest.useFakeTimers();
        window.sessionStorage.setItem("tweakui.performance.processes", "1");
        window.sessionStorage.setItem("tweakui.performance.process-columns", JSON.stringify([60, 100, 400, 80, 80, 120]));
        const processes = {container: false, cpu: [proc(3, "java", 99, GB)], memory: [proc(3, "java", 99, GB)]};
        const later = {container: false, cpu: [proc(4, "late", 5, GB)], memory: [proc(4, "late", 5, GB)]};
        const {root} = await started([adminReport(), liveData({processes}), liveData({processes: later})]);
        await jest.advanceTimersByTimeAsync(1000);
        const widths = by => Array.from(root.querySelectorAll(`[data-processes-by=${by}] col`)).map(c => c.style.width);
        const tableWidth = by => root.querySelector(`[data-processes-by=${by}]`).style.width;
        // The tab's widths, from before the reload
        expect([widths("cpu"), tableWidth("cpu")]).toEqual([["60px", "100px", "400px", "80px", "80px", "120px"], "840px"]);
        const handle = root.querySelector("[data-processes-by=cpu] [data-column='2']");
        expect([handle.getAttribute("role"), handle.getAttribute("aria-label")]).toEqual(["separator", "Resize Command Line"]);
        handle.dispatchEvent(new MouseEvent("pointerdown", {bubbles: true, clientX: 500}));
        handle.dispatchEvent(new MouseEvent("pointermove", {bubbles: true, clientX: 380}));
        expect(widths("memory")[2]).toBe("280px");
        // A refresh while dragging waits until the column is let go
        await jest.advanceTimersByTimeAsync(3000);
        expect(root.querySelector("[data-processes-by=cpu] tbody tr").getAttribute("data-pid")).toBe("3");
        handle.dispatchEvent(new MouseEvent("pointermove", {bubbles: true, clientX: 0}));
        handle.dispatchEvent(new MouseEvent("pointerup", {bubbles: true}));
        expect(root.querySelector("[data-processes-by=cpu] tbody tr").getAttribute("data-pid")).toBe("4");
        // No narrower than 40 pixels, and drawn again with the widths
        expect([widths("cpu")[2], widths("memory")[2], tableWidth("memory")]).toEqual(["40px", "40px", "480px"]);
        expect(JSON.parse(window.sessionStorage.getItem("tweakui.performance.process-columns"))).toEqual([60, 100, 40, 80, 80, 120]);
        const user = root.querySelector("[data-processes-by=memory] [data-column='3']");
        user.dispatchEvent(new KeyboardEvent("keydown", {bubbles: true, key: "ArrowRight"}));
        expect(widths("cpu")[3]).toBe("96px");
        user.dispatchEvent(new MouseEvent("dblclick", {bubbles: true}));
        expect([widths("cpu"), tableWidth("cpu")]).toEqual([["8%", "12%", "44%", "10%", "10%", "16%"], ""]);
        expect(window.sessionStorage.getItem("tweakui.performance.process-columns")).toBeNull();
    });

    test("Processes stays open for the tab over a reload, and says so where the server can't read its processes", async () => {
        jest.useFakeTimers();
        window.sessionStorage.setItem("tweakui.performance.processes", "1");
        const {root, fetchFn} = await started([adminReport(), liveData({processes: null}), adminReport(), liveData({processes: null})]);
        expect(root.querySelector("[data-process-view]").open).toBe(true);
        expect(words(root.querySelector("[data-processes]"))).toBe("Loading...");
        await jest.advanceTimersByTimeAsync(1000);
        expect(fetchFn.mock.calls[1][0]).toBe(LIVE + "?processes=1");
        expect(words(root.querySelector("[data-processes]"))).toBe("The server's processes can't be read.");
        // Refresh draws the page again with it on
        root.querySelector("[data-act=refresh]").click();
        await jest.advanceTimersByTimeAsync(0);
        expect(root.querySelector("[data-process-view]").open).toBe(true);
        expect(words(root.querySelector("[data-processes]"))).toBe("The server's processes can't be read.");
    });

    test("each drive's activity comes from two readings: per second, the size of one operation, busy and the wait", () => {
        const a = io(10, [drive("sde", 1000, 500, 0, 0, 2000, 100)]);
        const b = io(12, [drive("sde", 1400, 700, 4096 * 400, 65536 * 200, 2800, 1100), drive("sdf", 1, 1, 0, 0, 0, 0)]);
        expect(performancePage.diskShares(a, b)).toEqual({sde: {reads: 200, writes: 100, read_rate: 819200, write_rate: 6553600,
            read_size: 4096, write_size: 65536, busy: 0.5, wait: (800 / 600)}});
        // Windows counts idle time; a drive whose counters went back is left out; one reading gives nothing
        const win = (t, idle) => io(t, [{name: "C:", mounts: ["C:"], tasks: true, reads: 10, writes: 0, read_bytes: 0, write_bytes: 0,
            read_ms: 0, write_ms: 0, idle_ms: idle}]);
        expect(performancePage.diskShares(win(0, 0), win(4, 3000))["C:"]).toEqual({reads: 0, writes: 0, read_rate: 0,
            write_rate: 0, read_size: null, write_size: null, busy: 0.25, wait: null});
        expect(performancePage.diskShares(a, io(12, [drive("sde", 5, 700, 0, 0, 0, 0)]))).toEqual({});
        expect(performancePage.diskShares(null, b)).toBeNull();
        expect(performancePage.diskShares(b, b)).toBeNull();
    });

    test("a drive's card says where it is mounted and whether it holds the tasks, then its reads, writes, busy share and wait", () => {
        const d = Object.assign(drive("sde", 0, 0, 0, 0, 0, 0), {mounts: ["/webodm/app/media", "/webodm/venv"], tasks: true});
        const div = document.createElement("div");
        div.innerHTML = performancePage.driveCardHtml(d, null);
        expect(words(div)).toBe("sde \u00b7 Tasks Mounted At /webodm/app/media, /webodm/venv Activity Measuring...");
        div.innerHTML = performancePage.driveCardHtml(d, {reads: 2.5, writes: 1200, read_rate: 10240, write_rate: 75 * 1024 * 1024,
            read_size: 4096, write_size: 65536, busy: 0.97, wait: 3.25});
        expect(words(div)).toBe("sde \u00b7 Tasks Mounted At /webodm/app/media, /webodm/venv Reads 2.5/s \u00b7 10 KB/s \u00b7 4 KB each " +
            "Writes 1,200/s \u00b7 75 MB/s \u00b7 64 KB each Busy 97% Wait 3.3 ms per operation");
        expect(div.querySelector("[data-busy]").className).toBe("text-danger");
        expect(Array.from(div.querySelectorAll("[data-graph]")).map(g => g.getAttribute("data-graph"))).toEqual(["drive:sde:ops", "drive:sde:busy"]);
        div.innerHTML = performancePage.driveCardHtml(Object.assign({}, d, {tasks: false}), {reads: 0, writes: 0, read_rate: 0, write_rate: 0,
            read_size: null, write_size: null, busy: null, wait: null});
        expect(words(div)).toBe("sde Mounted At /webodm/app/media, /webodm/venv Reads None Writes None Wait No operations");
    });

    test("the drives' activity is refreshed with CPU Load, the tasks' drive first", async () => {
        jest.useFakeTimers();
        const disks = (t, reads) => io(t, [Object.assign(drive("sde", reads, 0, reads * 4096, 0, 0, 0), {tasks: true, mounts: ["/media"]}),
            drive("sdd", 0, 0, 0, 0, 0, 0)]);
        const first = report({server: Object.assign(report().server, {disk_io: disks(100, 0)})});
        const {root} = await started([json(first), json({cpu: null, nodes: [], disk_io: disks(101, 300)}),
            json({cpu: null, nodes: [], disk_io: disks(104, 900)})]);
        expect(Array.from(root.querySelectorAll("[data-server-cards] > [data-drive]")).map(c => c.getAttribute("data-drive"))).toEqual(["sde", "sdd"]);
        expect(words(root.querySelector("[data-drive=sde]"))).toContain("Measuring...");
        expect(root.querySelector(".tweakui-performance-disk-note")).not.toBeNull();
        await jest.advanceTimersByTimeAsync(1000);
        expect(words(root.querySelector("[data-drive=sde]"))).toContain("Reads 300/s \u00b7 1.2 MB/s \u00b7 4 KB each");
        expect(root.querySelector("[data-server]")).not.toBeNull();
        await jest.advanceTimersByTimeAsync(3000);
        expect(words(root.querySelector("[data-drive=sde]"))).toContain("Reads 200/s");
    });

    test("readings are kept for 30 minutes, and a graph draws those in its window with a gap where they stopped", () => {
        const history = {};
        for (let t = 0; t <= 31 * 60000; t += 60000) performancePage.record(history, "cpu", t, 0.5);
        performancePage.record(history, "cpu", 31 * 60000, null);
        expect(history.cpu[0][0]).toBe(60000);
        expect(history.cpu).toHaveLength(31);
        const view = {history: {cpu: [[0, 0], [1000, 0.5], [2000, 1], [60000, 0.25]]}, now: 60000, span: 60000, gap: 15000};
        const div = document.createElement("div");
        div.innerHTML = performancePage.graphHtml(view, "cpu", [{key: "cpu"}], "percent");
        const paths = Array.from(div.querySelectorAll("path:not(.tweakui-performance-graph-area)")).map(p => p.getAttribute("d"));
        // A percent graph from 0 (the bottom, 43) to 100% (the top, 1); the reading after a minute's gap is a run of its own
        expect(paths).toEqual(["M0.0 43.0 L5.0 22.0 L10.0 1.0", "M300.0 32.5 h0"]);
        expect(div.querySelectorAll(".tweakui-performance-graph-area")).toHaveLength(1);
        expect(performancePage.niceCeil(0)).toBe(1);
        expect(performancePage.niceCeil(130)).toBe(200);
        expect(performancePage.niceCeil(4200)).toBe(5000);
    });

    test("a graph's scale is inside it, the window is said once (following History Length), and two lines get a legend", () => {
        const div = document.createElement("div");
        const percent = {history: {cpu: [[0, 0.2]]}, now: 300000, span: 300000, gap: 15000};
        div.innerHTML = performancePage.graphHtml(percent, "cpu", [{key: "cpu"}], "percent");
        expect([div.querySelector(".tweakui-performance-graph-max").textContent, div.querySelector(".tweakui-performance-graph-zero").textContent])
            .toEqual(["100%", "0"]);
        expect(div.querySelector("line.tweakui-performance-graph-grid").getAttribute("y1")).toBe("22");
        expect(div.querySelector(".tweakui-performance-graph-legend")).toBeNull();
        expect([performancePage.spanText(300000), performancePage.spanText(30 * 60000), performancePage.spanText(20000)])
            .toEqual(["Graphs: last 5 min", "Graphs: last 30 min", "Graphs: last 20 s"]);
        // A rate graph shows its top only once it has readings; its two lines are named under it in their colours
        const rate = {history: {r: [[0, 3]]}, now: 60000, span: 60000, gap: 15000};
        div.innerHTML = performancePage.graphHtml({history: {}, now: 0, span: 60000, gap: 1}, "ops", [{key: "r", label: "Reads"}, {key: "w", label: "Writes"}], "rate");
        expect(div.querySelector(".tweakui-performance-graph-max")).toBeNull();
        div.innerHTML = performancePage.graphHtml(rate, "ops", [{key: "r", label: "Reads"}, {key: "w", label: "Writes"}], "rate");
        expect(div.querySelector(".tweakui-performance-graph-max").textContent).toBe("5/s");
        expect(Array.from(div.querySelectorAll(".tweakui-performance-graph-legend span")).map(e => [e.textContent.trim(), e.querySelector("i").className]))
            .toEqual([["Reads (/s)", "tweakui-performance-graph-swatch tweakui-performance-accent"], ["Writes (/s)", "tweakui-performance-graph-swatch theme-color-primary"]]);
        // Without a window yet (the page before its first reading), an empty graph
        div.innerHTML = performancePage.graphHtml(null, "cpu", [{key: "cpu"}], "percent");
        expect(div.querySelectorAll("path")).toHaveLength(0);
    });

    test("a rate graph has two lines, the first in the theme's link colour and the second in its text colour, up to its highest reading", () => {
        const view = {history: {r: [[0, 30], [3000, 130]], w: [[0, 10], [3000, 0]]}, now: 3000, span: 6000, gap: 15000};
        const div = document.createElement("div");
        div.innerHTML = performancePage.graphHtml(view, "ops", [{key: "r", label: "Reads"}, {key: "w", label: "Writes"}], "rate");
        expect(Array.from(div.querySelectorAll("g")).map(g => g.getAttribute("class"))).toEqual(["tweakui-performance-accent", "theme-color-primary"]);
        expect(div.querySelector(".tweakui-performance-graph-max").textContent).toBe("200/s");
        expect(div.querySelector("g:last-child path").getAttribute("d")).toBe("M150.0 40.9 L300.0 43.0");
        expect(performancePage.graphTip(view, ["r", "w"], ["Reads", "Writes"], "rate", 2000))
            .toBe("Reads 130/s \u00b7 Writes 0/s \u00b7 " + new Date(3000).toLocaleTimeString());
        expect(performancePage.graphTip(view, ["r"], [""], "rate", 60000)).toBe("");
    });

    test("the graphs fill as the page refreshes, keep their readings through Refresh, and show the readings under the pointer", async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date(2026, 10, 8, 12, 0, 0));
        const live = (busy) => json({cpu: cpu([busy, busy * 2 + 1000], 2), memory: {total: 64 * GB, free: 16 * GB, used: 48 * GB},
            nodes: [{id: 1, online: true, total_memory: 64 * GB, available_memory: 32 * GB}]});
        const first = report({server: Object.assign(report().server, {cpu: cpu([0, 0], 2)})});
        const {root, view} = await started([json(first), live(500), live(1000), json(first), live(1500)]);
        await jest.advanceTimersByTimeAsync(1000);
        await jest.advanceTimersByTimeAsync(3000);
        expect(view.state.history.cpu.map(p => p[1])).toEqual([0.25, 0.5]);
        expect(view.state.history.memory.map(p => p[1])).toEqual([62 / 64, 0.75, 0.75]);
        expect(view.state.history["node:1"].map(p => p[1])).toEqual([0.25, 0.5, 0.5]);
        await view.load();
        expect(view.state.history.cpu).toHaveLength(2);
        const graph = root.querySelector('[data-graph="cpu"]');
        graph.getBoundingClientRect = () => ({left: 0, width: 300, top: 0, height: 42});
        graph.dispatchEvent(new MouseEvent("pointermove", {bubbles: true, clientX: 300}));
        const tip = () => root.querySelector('[data-graph="cpu"] .tweakui-performance-graph-tip');
        expect(tip().textContent).toBe("50% \u00b7 " + new Date(2026, 10, 8, 12, 0, 4).toLocaleTimeString());
        await jest.advanceTimersByTimeAsync(3000);
        expect(tip()).not.toBeNull();
        root.dispatchEvent(new MouseEvent("pointerleave"));
        expect(tip()).toBeNull();
    });

    test("the graphs' accent is the theme's link colour, read from the page", async () => {
        const style = document.createElement("style");
        style.textContent = "a { color: rgb(1, 2, 3); }";
        document.head.appendChild(style);
        try {
            const {root} = await started([json(report())]);
            expect(root.style.getPropertyValue("--tweakui-performance-accent")).toBe("rgb(1, 2, 3)");
            expect(root.querySelector("a[hidden]")).toBeNull();
        } finally {
            style.remove();
        }
    });

    test("History Length starts from the page's value, redraws the graphs over the new window at once and saves it", async () => {
        const {root, fetchFn, view} = await started([json(report()), json({performance_history: 20})], 3, 10);
        expect(view.state.minutes).toBe(10);
        const slider = root.querySelector('[data-control="history"] .tweakui-performance-every-slider');
        slider.value = "20";
        slider.dispatchEvent(new Event("input"));
        expect(view.state.minutes).toBe(20);
        expect(root.querySelector("#tweakui-performance-history").value).toBe("20");
        slider.dispatchEvent(new Event("change"));
        await Promise.resolve();
        const [url, options] = fetchFn.mock.calls[1];
        expect(url).toBe("/api/plugins/tweakui/settings");
        expect(JSON.parse(options.body)).toEqual({performance_history: 20});
        // Refresh Every's box is its own
        expect(root.querySelector("#tweakui-performance-refresh").value).toBe("3");
    });

    test("no refresh is asked while the last is unanswered, and a failed one keeps the figures", async () => {
        jest.useFakeTimers();
        let answer;
        const pending = new Promise(r => { answer = r; });
        const {root, fetchFn} = await started([json(report()), pending, new Error("down"), json({cpu: null, nodes: []})]);
        await jest.advanceTimersByTimeAsync(20000);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        answer({ok: true, status: 200, json: () => Promise.resolve({cpu: null, memory: null, nodes: []})});
        await jest.advanceTimersByTimeAsync(3000);
        expect(fetchFn).toHaveBeenCalledTimes(3);
        await jest.advanceTimersByTimeAsync(3000);
        expect(fetchFn).toHaveBeenCalledTimes(4);
        expect(words(root.querySelector("[data-server]"))).toContain("Memory 2 GB free of 64 GB");
    });

    test("the refresh pauses while the browser tab is hidden and resumes at once when it shows again", async () => {
        jest.useFakeTimers();
        const {fetchFn} = await started([json(report()), json({cpu: null, nodes: []})]);
        Object.defineProperty(document, "hidden", {value: true, configurable: true});
        document.dispatchEvent(new Event("visibilitychange"));
        await jest.advanceTimersByTimeAsync(30000);
        expect(fetchFn).toHaveBeenCalledTimes(1);
        Object.defineProperty(document, "hidden", {value: false, configurable: true});
        document.dispatchEvent(new Event("visibilitychange"));
        await jest.advanceTimersByTimeAsync(0);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        delete document.hidden;
    });

    test("Refresh Every starts from the page's value, applies a change at once and saves it to the user's settings", async () => {
        jest.useFakeTimers();
        const saved = Object.assign({}, {performance_refresh: 7});
        const {root, fetchFn, view} = await started([json(report()), json({cpu: null, nodes: []}), json(saved), json({cpu: null, nodes: []})], 5);
        expect(view.state.seconds).toBe(5);
        await jest.advanceTimersByTimeAsync(1000);
        expect(fetchFn).toHaveBeenCalledTimes(2);
        const slider = root.querySelector(".tweakui-performance-every-slider"), box = root.querySelector("#tweakui-performance-refresh");
        slider.value = "7";
        slider.dispatchEvent(new Event("input"));
        expect(box.value).toBe("7");
        expect(view.state.seconds).toBe(7);
        slider.dispatchEvent(new Event("change"));
        await jest.advanceTimersByTimeAsync(0);
        const [url, options] = fetchFn.mock.calls[2];
        expect(url).toBe("/api/plugins/tweakui/settings");
        expect(options.method).toBe("PATCH");
        expect(JSON.parse(options.body)).toEqual({performance_refresh: 7});
        expect(window.TweakUI.settings.performance_refresh).toBe(7);
        await jest.advanceTimersByTimeAsync(6999);
        expect(fetchFn).toHaveBeenCalledTimes(3);
        await jest.advanceTimersByTimeAsync(1);
        expect(fetchFn).toHaveBeenCalledTimes(4);
    });

    test("a Refresh Every box out of range puts back the saved value and says why", async () => {
        const {root, fetchFn, view} = await started([json(report())]);
        const box = root.querySelector("#tweakui-performance-refresh");
        box.value = "12";
        box.dispatchEvent(new Event("change"));
        expect(box.value).toBe("3");
        expect(view.state.seconds).toBe(3);
        expect(root.querySelector(".tweakui-performance-every-status").textContent).toBe("Not saved: a whole number from 1 to 10");
        expect(fetchFn).toHaveBeenCalledTimes(1);
    });
});
