// 2D Map > Advanced Orthophoto Export: an "Orthophoto (Advanced)" entry in WebODM's Download Assets menu (a task's
// row on the Dashboard, a task's popup on the 2D map, the 3D model view), after its Orthophoto item, opens TweakUI's
// Export dialog: the orthophoto at a chosen size (a resolution, a percent of full size or its longest side), CRS,
// format and background, made by the plugin's API (export.py) as a job on WebODM's worker and downloaded through
// WebODM's /api/workers/, as WebODM's own export is. The dialog is WebODM's (a Bootstrap modal through jQuery, its
// FormDialog's markup), so it looks like WebODM's in every theme. The last choices are remembered in this browser.
// Closing the dialog during an export asks first; leaving the page cancels it. UMD, so Jest can load it.
(function (root, factory) {
    var node = typeof module === "object" && module.exports;
    var api = factory(node ? require("./core") : root.TweakUI);
    if (node) module.exports = api;
    else if (root.document) {
        // The dialog, for the 2D map's Export control (ortho_export_map.js, loaded next)
        root.TweakUI.orthoExport = api;
        root.TweakUI.feature(root, "ortho_export", api.start, {ready: true});
    }
})(typeof window !== "undefined" ? window : this, function (ui) {
    "use strict";

    // The WebODM elements it relies on, to check against a new WebODM: the Download Assets menu's list
    // (AssetDownloadButtons.jsx) and its Orthophoto item, whose link names the project and task
    var SELECTORS = {menu: ".asset-download-buttons .dropdown-menu", orthophoto: 'a[href$="/download/orthophoto.tif"]'};
    var NAME = "ortho_export";
    var el = ui.el;

    var LABEL = "Orthophoto (Advanced)";
    var ENTRY = "tweakui-ortho-export-entry";
    var STORE = "tweakui-ortho-export";
    // How often a job is checked, how many failed checks in a row end the wait, the dry run's pause after a change
    var POLL = 2000, RETRIES = 10, DRY_DELAY = 300;
    var PRESETS = [1, 2, 4, 8, 16];
    var IDS = /\/api\/projects\/([^/]+)\/tasks\/([^/]+)\/download\/orthophoto\.tif$/;

    var FORMATS = [
        {id: "gtiff-raw", label: "GeoTIFF (Raw)", hint: "Every band at its original values, for GIS (QGIS, ArcGIS, Global Mapper)."},
        {id: "gtiff-cad", label: "GeoTIFF (CAD)", hint: "Red, green and blue in a plain TIFF (no BigTIFF, up to 4 GB), for AutoCAD Map 3D and Civil 3D."},
        {id: "jpg", label: "JPEG + World File", hint: "A zip: the JPEG, its world file (.jgw) and .prj, for CAD and GIS."},
        {id: "png", label: "PNG + World File", hint: "A zip: the PNG, its world file (.pgw) and .prj, for CAD and GIS."},
        {id: "kmz", label: "KMZ", hint: "For Google Earth. Always in latitude and longitude, whatever the CRS."}
    ];
    var BACKGROUND_FORMATS = ["gtiff-cad", "png", "kmz"];
    var MODES = [{id: "resolution", label: "Resolution"}, {id: "percent", label: "Percent"},
        {id: "longest", label: "Longest Side"}];
    var CRS_CHOICES = [{id: "task", label: ""}, {id: "4326", label: "Lat/Lon (EPSG:4326)"},
        {id: "3857", label: "Web Mercator (EPSG:3857)"}, {id: "custom", label: "Custom EPSG"}];
    var DEFAULTS = {mode: "resolution", value: "", preset: 4, crs: "task", epsg: "", format: "gtiff-cad",
        background: "white"};

    // The menu

    // {project, task} from the Orthophoto item's link, or null
    function idsOf(href) {
        var m = IDS.exec(href || "");
        return m ? {project: decodeURIComponent(m[1]), task: decodeURIComponent(m[2])} : null;
    }

    // Adds the entry after each Orthophoto item that hasn't one; open(ids) on a click
    function addEntries(doc, open) {
        var menus = doc.querySelectorAll(SELECTORS.menu);
        for (var i = 0; i < menus.length; i++) {
            var link = menus[i].querySelector(SELECTORS.orthophoto);
            var ids = link && idsOf(link.getAttribute("href"));
            if (!ids || menus[i].querySelector("." + ENTRY)) continue;
            var li = el(doc, "li", ENTRY), a = el(doc, "a");
            a.href = "#";
            var icon = link.querySelector("i");
            a.appendChild(el(doc, "i", icon ? icon.className : "far fa-image fa-fw"));
            a.appendChild(doc.createTextNode(" " + LABEL));
            a.addEventListener("click", ui.guard(NAME, (function (taskIds) {
                return function (e) {
                    e.preventDefault();
                    open(taskIds);
                };
            })(ids)));
            li.appendChild(a);
            var item = link.closest("li") || link.parentNode;
            item.parentNode.insertBefore(li, item.nextSibling);
        }
    }

    // Numbers and units

    // How a resolution in a CRS's units is shown and typed: {unit, factor} (typed value = resolution * factor)
    function displayUnit(units, native) {
        if (units === "m") return native < 1 ? {unit: "cm/px", factor: 100} : {unit: "m/px", factor: 1};
        if (units === "ftUS") return {unit: "US ft/px", factor: 1};
        if (units === "ft") return {unit: "ft/px", factor: 1};
        if (units === "deg") return {unit: "°/px", factor: 1};
        return {unit: (units || "units") + "/px", factor: 1};
    }

    // A number for a box or a line: at most `digits` significant digits, no trailing zeros
    function round(n, digits) {
        if (!isFinite(n)) return "";
        return String(parseFloat(n.toPrecision(digits || 4)));
    }

    function size(bytes) {
        var units = ["bytes", "KB", "MB", "GB", "TB"], i = 0;
        while (bytes >= 1024 && i < units.length - 1) {
            bytes /= 1024;
            i++;
        }
        return (i === 0 ? String(bytes) : round(bytes, 3)) + " " + units[i];
    }

    function crsName(crs) {
        if (!crs) return "";
        return crs.epsg ? (crs.name ? crs.name + " (EPSG:" + crs.epsg + ")" : "EPSG:" + crs.epsg) : (crs.name || "");
    }

    // The request's size and CRS from the dialog's choices: {params} or {error}. native: the full size in the chosen
    // CRS {resolution, width, height, units}
    function sizeParams(choices, native) {
        var params = {};
        if (choices.crs === "4326" || choices.crs === "3857") params.epsg = parseInt(choices.crs, 10);
        else if (choices.crs === "custom") {
            var epsg = parseInt(choices.epsg, 10);
            if (!/^\s*\d+\s*$/.test(choices.epsg || "") || !(epsg > 0)) return {error: "Type an EPSG code."};
            params.epsg = epsg;
        }
        if (choices.mode === "resolution" && choices.preset) {
            params.scale = choices.preset;
            return {params: params};
        }
        var value = parseFloat(choices.value);
        if (!(value > 0) || !isFinite(value)) return {error: "Type a number more than 0."};
        if (choices.mode === "percent") {
            if (value > 100) return {error: "100% is full size, the most."};
            params.scale = 100 / value;
        } else if (choices.mode === "longest") {
            if (!native) return {error: "Waiting for the orthophoto's size…"};
            var longest = Math.max(native.width, native.height);
            if (value > longest) return {error: "Full size is " + longest + " px, the most."};
            params.scale = longest / value;
        } else {
            if (!native) return {error: "Waiting for the orthophoto's size…"};
            params.resolution = value / displayUnit(native.units, native.resolution).factor;
        }
        return {params: params};
    }

    // Remembered choices (this browser)

    function load(win) {
        var saved = {};
        try {
            saved = JSON.parse(win.localStorage.getItem(STORE) || "{}") || {};
        } catch (e) {
            saved = {};
        }
        var choices = {};
        Object.keys(DEFAULTS).forEach(function (k) {
            choices[k] = typeof saved[k] === typeof DEFAULTS[k] || (k === "preset" && saved[k] === null) ? saved[k] : DEFAULTS[k];
        });
        return choices;
    }

    function save(win, choices) {
        try {
            win.localStorage.setItem(STORE, JSON.stringify(choices));
        } catch (e) {
            // Private window or storage turned off: forgotten, the defaults next time
        }
    }

    // Talking to the server

    function request(doc, fetchFn, method, url, body, keepalive) {
        var options = {method: method, credentials: "same-origin", headers: {"X-CSRFToken": ui.csrfToken(doc)}};
        if (body !== undefined) {
            options.headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }
        if (keepalive) options.keepalive = true;
        return fetchFn(url, options).then(function (res) {
            return res.json().then(null, function () { return {}; }).then(function (data) {
                return {ok: res.ok, status: res.status, data: data || {}};
            });
        });
    }

    // The dialog

    function row(doc, label) {
        var r = el(doc, "div", "row form-group tweakui-export-row");
        r.appendChild(el(doc, "label", "col-sm-3 control-label", label));
        var body = el(doc, "div", "col-sm-9");
        r.appendChild(body);
        return {row: r, body: body};
    }

    function button(doc, className, text, iconClass) {
        var b = el(doc, "button", "btn " + className);
        b.type = "button";
        if (iconClass) {
            b.appendChild(el(doc, "i", iconClass));
            b.appendChild(doc.createTextNode(" "));
        }
        b.appendChild(el(doc, "span", null, text));
        return b;
    }

    // The Export dialog for a task: builds it and shows it. deps: fetch, jQuery ($, for the modal), navigate(url),
    // setTimeout, clearTimeout, now(). Returns its controller (for tests)
    function openDialog(doc, win, ids, deps) {
        deps = deps || {};
        var fetchFn = deps.fetch || function (url, options) { return win.fetch(url, options); };
        var $ = deps.$ !== undefined ? deps.$ : win.jQuery;
        var navigate = deps.navigate || function (url) { win.location.href = url; };
        var later = deps.setTimeout || function (fn, ms) { return win.setTimeout(fn, ms); };
        var cancelLater = deps.clearTimeout || function (t) { win.clearTimeout(t); };
        var now = deps.now || function () { return Date.now(); };
        var api = "/api/plugins/tweakui/export/" + encodeURIComponent(ids.project) + "/" + encodeURIComponent(ids.task);

        var choices = load(win);
        var info = null, natives = {}, dryTimer = null, drySeq = 0, job = null, closed = false;

        // The markup: WebODM's FormDialog
        var modal = el(doc, "div", "modal form-dialog tweakui-export");
        modal.tabIndex = -1;
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-labelledby", "tweakui-export-title");
        var content = el(doc, "div", "modal-content");
        var dialog = el(doc, "div", "modal-dialog");
        dialog.appendChild(content);
        modal.appendChild(dialog);
        var header = el(doc, "div", "modal-header");
        var closeX = el(doc, "button", "close");
        closeX.type = "button";
        closeX.setAttribute("aria-label", "Close");
        closeX.appendChild(el(doc, "span", null, "×"));
        var title = el(doc, "h4", "modal-title", "Advanced Orthophoto Export");
        title.id = "tweakui-export-title";
        var subtitle = el(doc, "div", "tweakui-export-subtitle");
        header.appendChild(closeX);
        header.appendChild(title);
        header.appendChild(subtitle);
        content.appendChild(header);

        var body = el(doc, "div", "modal-body");
        var error = el(doc, "div", "alert alert-warning tweakui-export-error");
        error.hidden = true;
        var loading = el(doc, "p", "tweakui-export-loading");
        loading.appendChild(el(doc, "i", "fa fa-circle-notch fa-spin"));
        loading.appendChild(doc.createTextNode(" Reading the orthophoto…"));
        var form = el(doc, "div", "form-horizontal");
        form.hidden = true;
        body.appendChild(error);
        body.appendChild(loading);
        body.appendChild(form);
        content.appendChild(body);

        var about = el(doc, "p", "tweakui-export-about");
        form.appendChild(about);

        // Size: the way, the box and its unit, the presets
        var sizeRow = row(doc, "Size:");
        var modeGroup = el(doc, "div", "btn-group tweakui-export-modes");
        modeGroup.setAttribute("role", "group");
        var modeButtons = {};
        MODES.forEach(function (m) {
            var b = button(doc, "btn-default btn-sm", m.label);
            b.setAttribute("data-mode", m.id);
            modeButtons[m.id] = b;
            modeGroup.appendChild(b);
        });
        var valueLine = el(doc, "div", "tweakui-export-value form-inline");
        var valueBox = el(doc, "input", "form-control");
        valueBox.type = "number";
        valueBox.min = "0";
        valueBox.step = "any";
        valueBox.setAttribute("aria-label", "Size");
        var unit = el(doc, "span", "tweakui-export-unit");
        valueLine.appendChild(valueBox);
        valueLine.appendChild(unit);
        var presets = el(doc, "div", "btn-group tweakui-export-presets");
        var presetButtons = {};
        PRESETS.forEach(function (k) {
            var b = button(doc, "btn-default btn-sm", k === 1 ? "Full" : k + "x");
            b.setAttribute("data-preset", String(k));
            b.title = k === 1 ? "Full size" : k + " times smaller than full size";
            presetButtons[k] = b;
            presets.appendChild(b);
        });
        sizeRow.body.appendChild(modeGroup);
        sizeRow.body.appendChild(valueLine);
        sizeRow.body.appendChild(presets);
        form.appendChild(sizeRow.row);

        // CRS
        var crsRow = row(doc, "CRS:");
        var crsSelect = el(doc, "select", "form-control");
        crsSelect.setAttribute("aria-label", "CRS");
        CRS_CHOICES.forEach(function (c) {
            var o = el(doc, "option", null, c.label);
            o.value = c.id;
            crsSelect.appendChild(o);
        });
        var epsgBox = el(doc, "input", "form-control tweakui-export-epsg");
        epsgBox.type = "number";
        epsgBox.min = "1";
        epsgBox.placeholder = "EPSG";
        epsgBox.setAttribute("aria-label", "EPSG code");
        crsRow.body.appendChild(crsSelect);
        crsRow.body.appendChild(epsgBox);
        form.appendChild(crsRow.row);

        // Format
        var formatRow = row(doc, "Format:");
        var formatSelect = el(doc, "select", "form-control");
        formatSelect.setAttribute("aria-label", "Format");
        FORMATS.forEach(function (f) {
            var o = el(doc, "option", null, f.label);
            o.value = f.id;
            formatSelect.appendChild(o);
        });
        var formatHint = el(doc, "p", "tweakui-export-hint");
        formatRow.body.appendChild(formatSelect);
        formatRow.body.appendChild(formatHint);
        form.appendChild(formatRow.row);

        // Background
        var backgroundRow = row(doc, "Background:");
        var backgrounds = {};
        ["white", "transparent"].forEach(function (b) {
            var label = el(doc, "label", "radio-inline");
            var radio = el(doc, "input");
            radio.type = "radio";
            radio.name = "tweakui-export-background";
            radio.value = b;
            backgrounds[b] = radio;
            label.appendChild(radio);
            label.appendChild(doc.createTextNode(" " + (b === "white" ? "White" : "Transparent")));
            backgroundRow.body.appendChild(label);
        });
        form.appendChild(backgroundRow.row);

        var result = el(doc, "p", "tweakui-export-result");
        result.setAttribute("aria-live", "polite");
        form.appendChild(result);

        // The footer: Cancel and Download, or the question while exporting
        var footer = el(doc, "div", "modal-footer");
        var actions = el(doc, "div", "pull-right tweakui-export-actions");
        var cancelButton = button(doc, "btn-default", "Cancel");
        var downloadButton = button(doc, "btn-primary save", "Download", "glyphicon glyphicon-download");
        actions.appendChild(cancelButton);
        actions.appendChild(downloadButton);
        var ask = el(doc, "div", "tweakui-export-ask");
        ask.hidden = true;
        ask.appendChild(el(doc, "span", "tweakui-export-question", "Stop the export?"));
        var keepButton = button(doc, "btn-default", "Keep Exporting");
        var stopButton = button(doc, "btn-danger", "Stop");
        ask.appendChild(keepButton);
        ask.appendChild(stopButton);
        footer.appendChild(actions);
        footer.appendChild(ask);
        content.appendChild(footer);

        // Showing the choices

        function nativeNow() {
            return natives[choices.crs === "custom" ? "epsg:" + choices.epsg : choices.crs] || null;
        }

        function showError(text) {
            error.textContent = text || "";
            error.hidden = !text;
        }

        function render() {
            var native = nativeNow();
            Object.keys(modeButtons).forEach(function (m) {
                var on = choices.mode === m;
                modeButtons[m].classList.toggle("active", on);
                modeButtons[m].setAttribute("aria-pressed", on ? "true" : "false");
            });
            presets.hidden = choices.mode !== "resolution";
            PRESETS.forEach(function (k) {
                presetButtons[k].classList.toggle("active", choices.mode === "resolution" && choices.preset === k);
            });
            if (choices.mode === "resolution") {
                var du = native ? displayUnit(native.units, native.resolution) : null;
                unit.textContent = du ? du.unit : "";
                if (choices.preset && native) valueBox.value = round(native.resolution * choices.preset * du.factor, 4);
                else if (!choices.preset) valueBox.value = choices.value;
            } else {
                unit.textContent = choices.mode === "percent" ? "%" : "px";
                valueBox.value = choices.value;
            }
            crsSelect.value = choices.crs;
            epsgBox.hidden = choices.crs !== "custom";
            epsgBox.value = choices.epsg;
            formatSelect.value = choices.format;
            var format = FORMATS.filter(function (f) { return f.id === choices.format; })[0] || FORMATS[0];
            formatHint.textContent = format.hint;
            backgroundRow.row.hidden = BACKGROUND_FORMATS.indexOf(choices.format) === -1;
            backgrounds[choices.background === "transparent" ? "transparent" : "white"].checked = true;
        }

        function setResult(text, refused) {
            result.textContent = text;
            result.classList.toggle("alert", !!refused);
            result.classList.toggle("alert-warning", !!refused);
            downloadButton.disabled = !!refused || !!job;
        }

        function params() {
            var p = sizeParams(choices, nativeNow());
            if (p.error) return p;
            p.params.format = choices.format;
            p.params.background = choices.background;
            return p;
        }

        // The output's size and name, asked of the server a moment after the last change
        function dryRun() {
            cancelLater(dryTimer);
            var p = params();
            if (p.error) {
                setResult(p.error, true);
                return;
            }
            setResult("…", false);
            var seq = ++drySeq;
            dryTimer = later(ui.guard(NAME, function () {
                request(doc, fetchFn, "POST", api, Object.assign({dry_run: true}, p.params)).then(ui.guard(NAME, function (r) {
                    if (seq !== drySeq || closed) return;
                    if (!r.ok) {
                        setResult(r.data.detail || "Error " + r.status, true);
                        return;
                    }
                    setResult(r.data.width + " x " + r.data.height + " px, about " + size(r.data.estimated_bytes) +
                        " before compression: " + r.data.filename, false);
                }), ui.guard(NAME, function () {
                    if (seq !== drySeq || closed) return;
                    setResult("The size couldn't be checked (no answer from the server).", false);
                }));
            }), DRY_DELAY);
        }

        // The full size in another CRS (a dry run at full size there), then the size line
        function changed() {
            save(win, choices);
            render();
            var key = choices.crs === "custom" ? "epsg:" + choices.epsg : choices.crs;
            if (natives[key] || (choices.crs === "custom" && !/^\d+$/.test(choices.epsg))) {
                dryRun();
                return;
            }
            var p = sizeParams({crs: choices.crs, epsg: choices.epsg, mode: "percent", value: "100"}, null);
            setResult("…", false);
            request(doc, fetchFn, "POST", api, Object.assign({dry_run: true, format: "gtiff-raw"}, p.params || {}))
                .then(ui.guard(NAME, function (r) {
                    if (closed) return;
                    if (!r.ok) {
                        setResult(r.data.detail || "Error " + r.status, true);
                        return;
                    }
                    natives[key] = {resolution: r.data.resolution, width: r.data.width, height: r.data.height,
                        units: r.data.units};
                    render();
                    dryRun();
                }), ui.guard(NAME, function () {
                    if (!closed) setResult("The size couldn't be checked (no answer from the server).", false);
                }));
        }

        // Exporting

        function exporting(on) {
            [valueBox, crsSelect, epsgBox, formatSelect].forEach(function (c) { c.disabled = on; });
            Object.keys(modeButtons).forEach(function (m) { modeButtons[m].disabled = on; });
            PRESETS.forEach(function (k) { presetButtons[k].disabled = on; });
            backgrounds.white.disabled = backgrounds.transparent.disabled = on;
            downloadButton.disabled = on;
            downloadButton.firstChild.className = on ? "fa fa-circle-notch fa-spin" : "glyphicon glyphicon-download";
            if (!on) downloadButton.lastChild.textContent = "Download";
        }

        function progress(perc) {
            downloadButton.lastChild.textContent = "Exporting…" + (perc !== null && perc !== undefined ? " " + Math.round(perc) + "%" : "");
        }

        function cancelJob(keepalive) {
            if (!job) return;
            var id = job.id;
            job = null;
            win.removeEventListener("pagehide", onLeave);
            request(doc, fetchFn, "POST", "/api/workers/cancel/" + encodeURIComponent(id), undefined, keepalive)
                .then(null, function () { /* the server cleans up after 24 hours anyway */ });
        }

        function failed(text) {
            cancelJob(false);
            exporting(false);
            hideAsk();
            showError(text);
        }

        var onLeave = ui.guard(NAME, function () { cancelJob(true); });

        function check() {
            if (!job || closed) return;
            var current = job;
            if (now() > current.until) {
                failed("The export didn't finish: the server may have restarted. Try again.");
                return;
            }
            request(doc, fetchFn, "GET", "/api/workers/check/" + encodeURIComponent(current.id)).then(ui.guard(NAME, function (r) {
                if (job !== current) return;
                if (!r.ok) throw new Error("Error " + r.status);
                current.misses = 0;
                if (r.data.error) {
                    failed(r.data.error);
                } else if (r.data.ready) {
                    job = null;
                    win.removeEventListener("pagehide", onLeave);
                    navigate("/api/workers/get/" + encodeURIComponent(current.id) + "?filename=" + encodeURIComponent(current.filename));
                    hide();
                } else {
                    if (typeof r.data.progress === "number") progress(r.data.progress);
                    current.timer = later(ui.guard(NAME, check), POLL);
                }
            })).then(null, ui.guard(NAME, function () {
                if (job !== current) return;
                current.misses = (current.misses || 0) + 1;
                if (current.misses >= RETRIES) failed("Lost touch with the server. Try again.");
                else current.timer = later(ui.guard(NAME, check), POLL);
            }));
        }

        function download() {
            var p = params();
            if (p.error) {
                setResult(p.error, true);
                return;
            }
            showError("");
            exporting(true);
            progress(null);
            request(doc, fetchFn, "POST", api, p.params).then(ui.guard(NAME, function (r) {
                if (closed) return;
                if (!r.ok) {
                    exporting(false);
                    showError(r.data.detail || "Error " + r.status);
                    return;
                }
                if (r.data.url) {
                    exporting(false);
                    navigate(r.data.url);
                    hide();
                    return;
                }
                job = {id: r.data.celery_task_id, filename: r.data.filename, misses: 0,
                    until: now() + (r.data.deadline || 3600) * 1000};
                win.addEventListener("pagehide", onLeave);
                job.timer = later(ui.guard(NAME, check), POLL);
            }), ui.guard(NAME, function () {
                if (closed) return;
                exporting(false);
                showError("The export couldn't be started (no answer from the server). Try again.");
            }));
        }

        // Closing: asks first during an export

        function showAsk() {
            actions.hidden = true;
            ask.hidden = false;
            keepButton.focus();
        }

        function hideAsk() {
            actions.hidden = false;
            ask.hidden = true;
        }

        function hide() {
            if (closed) return;
            closed = true;
            cancelLater(dryTimer);
            if ($ && $.fn && $.fn.modal) $(modal).modal("hide");
            else removeModal();
        }

        function removeModal() {
            closed = true;
            if (modal.parentNode) modal.parentNode.removeChild(modal);
        }

        function requestClose() {
            if (job) showAsk();
            else hide();
        }

        // Events

        closeX.addEventListener("click", ui.guard(NAME, requestClose));
        cancelButton.addEventListener("click", ui.guard(NAME, requestClose));
        keepButton.addEventListener("click", ui.guard(NAME, hideAsk));
        stopButton.addEventListener("click", ui.guard(NAME, function () {
            cancelJob(false);
            hide();
        }));
        downloadButton.addEventListener("click", ui.guard(NAME, download));
        modal.addEventListener("keydown", ui.guard(NAME, function (e) {
            if (e.key === "Escape" || e.key === "Esc") {
                e.preventDefault();
                e.stopPropagation();
                requestClose();
            }
        }));
        Object.keys(modeButtons).forEach(function (m) {
            modeButtons[m].addEventListener("click", ui.guard(NAME, function () {
                if (choices.mode === m) return;
                choices.mode = m;
                choices.preset = null;
                choices.value = m === "percent" ? "25" : m === "longest" ? String(longestDefault()) : valueBox.value;
                changed();
            }));
        });
        PRESETS.forEach(function (k) {
            presetButtons[k].addEventListener("click", ui.guard(NAME, function () {
                choices.preset = k;
                changed();
            }));
        });
        valueBox.addEventListener("input", ui.guard(NAME, function () {
            choices.value = valueBox.value;
            if (choices.mode === "resolution") choices.preset = null;
            save(win, choices);
            PRESETS.forEach(function (k) { presetButtons[k].classList.remove("active"); });
            dryRun();
        }));
        crsSelect.addEventListener("change", ui.guard(NAME, function () {
            choices.crs = crsSelect.value;
            changed();
        }));
        epsgBox.addEventListener("input", ui.guard(NAME, function () {
            choices.epsg = epsgBox.value;
            changed();
        }));
        formatSelect.addEventListener("change", ui.guard(NAME, function () {
            choices.format = formatSelect.value;
            changed();
        }));
        Object.keys(backgrounds).forEach(function (b) {
            backgrounds[b].addEventListener("change", ui.guard(NAME, function () {
                choices.background = b;
                changed();
            }));
        });

        function longestDefault() {
            var native = nativeNow();
            return native ? Math.round(Math.max(native.width, native.height) / 4) : 1000;
        }

        // Showing it

        doc.body.appendChild(modal);
        if ($ && $.fn && $.fn.modal) {
            $(modal).on("hidden.bs.modal", ui.guard(NAME, removeModal));
            $(modal).modal({backdrop: "static", keyboard: false, show: true});
        } else {
            modal.classList.add("in");
            modal.style.display = "block";
        }

        request(doc, fetchFn, "GET", api).then(ui.guard(NAME, function (r) {
            if (closed) return;
            loading.hidden = true;
            if (!r.ok) {
                showError(r.data.detail || "Error " + r.status);
                downloadButton.hidden = true;
                return;
            }
            info = r.data;
            subtitle.textContent = info.name || "";
            CRS_CHOICES[0].label = "The task's: " + crsName(info.crs);
            crsSelect.options[0].textContent = CRS_CHOICES[0].label;
            natives.task = {resolution: info.resolution, width: info.width, height: info.height, units: info.crs.units};
            var du = displayUnit(info.crs.units, info.resolution);
            about.textContent = info.width + " x " + info.height + " px at " + round(info.resolution * du.factor, 4) + " " +
                du.unit + ", " + crsName(info.crs) + (info.crop ? ". Cut to the task's crop." : ".");
            if (!info.rgb) {
                for (var i = 0; i < formatSelect.options.length; i++) {
                    formatSelect.options[i].disabled = formatSelect.options[i].value !== "gtiff-raw";
                }
                choices.format = "gtiff-raw";
                formatRow.body.appendChild(el(doc, "p", "tweakui-export-hint",
                    "This orthophoto has no red, green and blue bands: only GeoTIFF (Raw) can take it."));
            }
            form.hidden = false;
            changed();
        }), ui.guard(NAME, function () {
            if (closed) return;
            loading.hidden = true;
            showError("The orthophoto couldn't be read (no answer from the server).");
            downloadButton.hidden = true;
        }));
        render();

        return {modal: modal, choices: choices, download: download, requestClose: requestClose, hide: hide,
            job: function () { return job; }, elements: {valueBox: valueBox, crsSelect: crsSelect, epsgBox: epsgBox,
                formatSelect: formatSelect, result: result, error: error, about: about, downloadButton: downloadButton,
                cancelButton: cancelButton, closeX: closeX, keepButton: keepButton, stopButton: stopButton, ask: ask,
                actions: actions, modeButtons: modeButtons, presetButtons: presetButtons, backgrounds: backgrounds,
                backgroundRow: backgroundRow.row, subtitle: subtitle, unit: unit}};
    }

    function start(doc, win) {
        if (!ui.settingsOf(win).ortho_export) return;
        var open = function (ids) { openDialog(doc, win, ids); };
        addEntries(doc, open);
        if (!win.MutationObserver) return;
        // WebODM renders the menu with a task's row, the map's popup and the 3D view, and again on changes: the
        // entries are checked once a frame at most
        var pending = false;
        var observer = new win.MutationObserver(ui.guard(NAME, function () {
            if (pending) return;
            pending = true;
            (win.requestAnimationFrame || function (fn) { return win.setTimeout(fn, 16); })(ui.guard(NAME, function () {
                pending = false;
                addEntries(doc, open);
            }));
        }));
        observer.observe(doc.body, {childList: true, subtree: true});
        win.addEventListener("pagehide", function () { observer.disconnect(); });
    }

    return {start: start, SELECTORS: SELECTORS, idsOf: idsOf, addEntries: addEntries, displayUnit: displayUnit,
        sizeParams: sizeParams, round: round, size: size, load: load, save: save, openDialog: openDialog,
        LABEL: LABEL, ENTRY: ENTRY, STORE: STORE, POLL: POLL, RETRIES: RETRIES, DRY_DELAY: DRY_DELAY};
});
