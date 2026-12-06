// The TweakUI settings page (templates/settings.html): the navigation pane shows one category at a time (from the
// address's #hash, General by default), and each setting is saved as soon as it is changed: a checkbox as true or
// false, a radio button (Themes) as its value, a number setting's box as its whole number (its slider, in steps or
// through its list of values, sets the box as it moves and saves when let go; a number out of range, not whole or
// not one of its values is put back, saying why). A new theme, or the theme menu, the Storage or the Performance view
// turned on or off, reloads the page to show it (the header, the side menu). A save shows a green "Saved" banner at
// the top of the category for 3 seconds (after the reload too); a refused one, a red banner saying why, until the next change.
// Settings in a data-depends box are greyed out and disabled while the setting it names is off (or itself disabled,
// for a box within another). A setting with a
// data-preview gets a thumbnail of its screenshot (public/previews/<name>.webp), which a click shows full size in an
// overlay (Esc, a click or its x closes it); a screenshot that doesn't load hides its thumbnail. On a phone the thumbnail
// is a Preview link (main.css). A setting's More button shows the rest of its description, and Less hides it again.
// 2D Map > Speed's Distance and Amount show the memory their tiles may take, updated as they change.
// UMD, so Jest can load it.
(function (root, factory) {
    var node = typeof module === "object" && module.exports;
    var api = factory(node ? require("./core") : root.TweakUI);
    if (node) module.exports = api;
    else if (root.document) root.TweakUI.feature(root, "settings_page", api.start);
})(typeof window !== "undefined" ? window : this, function (ui) {
    "use strict";

    function each(list, fn) { Array.prototype.forEach.call(list, fn); }

    // Shows the category named by the hash, or the first one when it names none
    function showSection(page, hash) {
        var name = (hash || "").replace(/^#/, "");
        if (!page.querySelector("section[data-section='" + name + "']")) {
            name = page.querySelector("section[data-section]").getAttribute("data-section");
        }
        each(page.querySelectorAll("section[data-section]"), function (s) {
            s.hidden = s.getAttribute("data-section") !== name;
        });
        each(page.querySelectorAll(".tweakui-nav a[data-section]"), function (a) {
            var active = a.getAttribute("data-section") === name;
            a.className = a.className.replace(/\s*\b(active|theme-background-highlight)\b(?!-)/g, "");
            if (active) a.className += " active theme-background-highlight";
            if (active) a.setAttribute("aria-selected", "true");
            else a.removeAttribute("aria-selected");
        });
        return name;
    }

    // Greys out and disables the settings of each data-depends box whose setting is off
    function applyDepends(page) {
        each(page.querySelectorAll("[data-depends]"), function (box) {
            var parent = page.querySelector("input[data-setting='" + box.getAttribute("data-depends") + "']");
            var off = !!parent && (!parent.checked || parent.disabled);
            box.className = box.className.replace(/\s*\btweakui-off\b/, "") + (off ? " tweakui-off" : "");
            each(box.querySelectorAll("input"), function (input) { input.disabled = off; });
        });
    }

    // How long the "Saved" banner stays, and the flag that shows it again after a save reloads the page
    var SHOWN = 3000, RELOADED = "tweakuiSaved";

    // The banner: "Saved" for 3 seconds, a failure until the next change, nothing for an empty text
    function setStatus(page, text, failed) {
        var status = page.querySelector(".tweakui-status");
        if (!status) return;
        clearTimeout(status.tweakuiTimer);
        if (!text) {
            status.className = "tweakui-status theme-border";
            return;
        }
        var doc = status.ownerDocument, icon = doc.createElement("i"), label = doc.createElement("span");
        icon.className = "fa " + (failed ? "fa-exclamation-circle" : "fa-check-circle");
        icon.setAttribute("aria-hidden", "true");
        label.textContent = text;
        status.textContent = "";
        status.appendChild(icon);
        status.appendChild(label);
        status.className = "tweakui-status theme-border tweakui-shown " +
            (failed ? "theme-background-failed" : "theme-background-success");
        if (!failed) status.tweakuiTimer = setTimeout(function () { setStatus(page, "", false); }, SHOWN);
    }

    function storage(win) {
        try {
            return win.sessionStorage || null;
        } catch (e) {
            return null;
        }
    }

    // A number setting's list of values (data-values="0,50,100,200,300,400"), or null when it takes any in its range
    function valuesOf(input) {
        var list = input.getAttribute("data-values");
        return list ? list.split(",").map(Number) : null;
    }

    // A number setting's box: its whole number, or why it isn't one the setting takes
    function numberOf(input) {
        var values = valuesOf(input), number = ui.wholeNumber(input.value, Number(input.min), Number(input.max));
        if (values && values.indexOf(number) === -1) {
            return "one of " + values.slice(0, -1).join(", ") + " or " + values[values.length - 1];
        }
        return number;
    }

    // The value a number setting's slider stands at (its position, for one with a list of values)
    function sliderValue(slider) {
        var values = valuesOf(slider);
        return values ? String(values[Number(slider.value)]) : slider.value;
    }

    // A number setting back to its saved value, its slider too
    function putBack(page, input) {
        input.value = input.getAttribute("data-saved");
        var slider = page.querySelector("input[data-slider-of='" + input.getAttribute("data-setting") + "']");
        if (!slider) return;
        var values = valuesOf(slider);
        slider.value = values ? String(Math.max(0, values.indexOf(Number(input.value)))) : input.value;
    }

    // PATCHes one setting; a failure puts the control back as it was and says why
    function save(page, input, fetchFn, doc, win, previous) {
        var name = input.getAttribute("data-setting"), radio = input.type === "radio", changes = {};
        var number = input.type === "number";
        var value = radio ? input.value : number ? numberOf(input) : input.checked;
        changes[name] = value;
        // A checkbox's last saved state (before this change, the first time), put back on a failure: clicked twice
        // quickly with both failing, it ends as saved, not as the first click left it
        if (!radio && !number && !input.hasAttribute("data-confirmed")) input.setAttribute("data-confirmed", value ? "0" : "1");
        setStatus(page, "", false);
        return fetchFn(page.getAttribute("data-api") + "settings", {
            method: "PATCH",
            credentials: "same-origin",
            headers: {"Content-Type": "application/json", "X-CSRFToken": ui.csrfToken(doc)},
            body: JSON.stringify(changes)
        }).then(function (res) {
            return res.json().then(null, function () { return {}; }).then(function (body) {
                if (!res.ok) throw new Error(body.detail || ("Error " + res.status));
                if (win.TweakUI) win.TweakUI.settings = body;
                if (!radio && !number) input.setAttribute("data-confirmed", value ? "1" : "0");
                if (number) {
                    input.setAttribute("data-saved", String(value));
                    putBack(page, input);
                }
                // The page's scripts that follow a change at once (Surprise Me, the navigation pane)
                if (typeof win.CustomEvent === "function") doc.dispatchEvent(new win.CustomEvent("tweakuiSettingsChanged", {detail: body}));
                setStatus(page, "Saved", false);
                if (name === "theme" || name === "show_theme_menu" || name === "storage_view" || name === "performance_view") {
                    var store = storage(win);
                    try {
                        if (store) store.setItem(RELOADED, "1");
                    } catch (e) { /* no banner after the reload */ }
                    win.location.reload();
                }
            });
        }).then(null, function (e) {
            if (number) putBack(page, input);
            else if (!radio) input.checked = input.getAttribute("data-confirmed") === "1";
            else if (previous) previous.checked = true;
            applyDepends(page);
            setStatus(page, "Not saved: " + e.message, true);
        });
    }

    // A link acting as a button: a click, Enter or Space runs fn and leaves the address (its hash picks the category) alone
    function pressed(link, fn) {
        link.addEventListener("click", function (e) { e.preventDefault(); fn(); });
        link.addEventListener("keydown", function (e) {
            if (e.key === " " || e.keyCode === 32) { e.preventDefault(); fn(); }
        });
    }

    // The overlay showing a screenshot full size; closing it gives the focus back to the thumbnail
    function enlarge(doc, button) {
        var overlay = doc.createElement("div"), backdrop = doc.createElement("div"), figure = doc.createElement("figure");
        var img = doc.createElement("img"), close = doc.createElement("button"), caption = doc.createElement("figcaption");
        overlay.className = "tweakui-preview-overlay";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        overlay.setAttribute("aria-label", button.getAttribute("title"));
        backdrop.className = "modal-backdrop in";
        figure.className = "theme-secondary theme-border";
        img.src = button.querySelector("img").getAttribute("src");
        img.alt = button.querySelector("img").alt;
        caption.textContent = button.getAttribute("title");
        close.type = "button";
        close.className = "close";
        close.setAttribute("aria-label", "Close");
        close.innerHTML = "&times;";
        figure.appendChild(close);
        figure.appendChild(img);
        figure.appendChild(caption);
        overlay.appendChild(backdrop);
        overlay.appendChild(figure);
        function onKey(e) { if (e.key === "Escape" || e.keyCode === 27) shut(); }
        function shut() {
            doc.removeEventListener("keydown", onKey);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
            button.focus();
        }
        overlay.addEventListener("click", shut);
        doc.addEventListener("keydown", onKey);
        doc.body.appendChild(overlay);
        close.focus();
        return overlay;
    }

    // A thumbnail beside each setting with a data-preview, titled with the setting's name
    function addPreviews(page, doc) {
        var base = page.getAttribute("data-previews");
        if (!base) return;
        each(page.querySelectorAll("[data-preview]"), function (box) {
            if (box.querySelector(".tweakui-preview")) return;
            var label = box.querySelector("label");
            var name = label ? label.textContent.replace(/\s+/g, " ").trim()
                : (box.closest("section") && box.closest("section").querySelector("h4").textContent.trim());
            // A link acting as a button, so a phone's Preview link takes the theme's link colour
            var button = doc.createElement("a"), img = doc.createElement("img"), text = doc.createElement("span");
            button.href = "#";
            button.setAttribute("role", "button");
            button.className = "tweakui-preview theme-border";
            button.setAttribute("title", name);
            img.src = base + box.getAttribute("data-preview") + ".webp";
            img.alt = name;
            img.setAttribute("loading", "lazy");
            img.addEventListener("error", function () {
                button.hidden = true;
                box.className = box.className.replace(/\s*\btweakui-has-preview\b/, "");
            });
            text.className = "tweakui-preview-text";
            text.textContent = "Preview";
            button.appendChild(img);
            button.appendChild(text);
            pressed(button, function () { enlarge(doc, button); });
            box.appendChild(button);
            box.className += " tweakui-has-preview";
        });
    }

    // More shows the rest of a setting's description under its summary, then reads Less
    function addMore(page) {
        each(page.querySelectorAll(".tweakui-more-toggle"), function (button) {
            pressed(button, function () {
                var more = page.querySelector("#" + button.getAttribute("aria-controls"));
                if (!more) return;
                var open = more.hidden;
                more.hidden = !open;
                button.setAttribute("aria-expanded", String(open));
                button.textContent = open ? "Less" : "More";
            });
        });
    }

    // Memory estimates under 2D Map > Speed's Distance (Preload Tile Panning) and Amount (Keep More Tiles), for a map filling a
    // window of this size on this screen: the extra tiles one layer holds, at the memory a tile took in Chromium
    // (0.35 MB, measured on a 4.0.0 dev server: a 512-pixel image, kept compressed while off screen). The tiles are
    // counted as map_tiles.js and Leaflet do: 512-pixel tiles drawn at half size on a high-resolution screen (Leaflet's
    // detectRetina), a range of tiles covering the view (plus Preload Tile Panning's share each side), and Keep More's columns
    // and rows beyond it in place of WebODM's 2
    var TILE_MB = 0.35, TILE_PX = 512, WEBODM_KEEP = 2;

    function tileSide(dpr) { return dpr > 1 ? TILE_PX / 2 : TILE_PX; }

    // The tiles a range covering px pixels may take along one side
    function span(px, side) { return Math.ceil(px / side) + 1; }

    // The tiles Preload Tile Panning loads beyond those in view, for a share of the view each side
    function loadAheadTiles(width, height, dpr, ahead) {
        var side = tileSide(dpr), grow = 1 + 2 * ahead;
        return span(width * grow, side) * span(height * grow, side) - span(width, side) * span(height, side);
    }

    // The most tiles Keep More Tiles keeps beyond WebODM's own, around what is loaded (with Preload Tile Panning's share)
    function keepMoreTiles(width, height, dpr, keep, ahead) {
        var side = tileSide(dpr), grow = 1 + 2 * ahead;
        var cols = span(width * grow, side), rows = span(height * grow, side);
        var kx = WEBODM_KEEP + Math.ceil(width * keep / side), ky = WEBODM_KEEP + Math.ceil(height * keep / side);
        return (cols + 2 * kx) * (rows + 2 * ky) - (cols + 2 * WEBODM_KEEP) * (rows + 2 * WEBODM_KEEP);
    }

    // Megabytes as said: to 5 MB below 100, to 10 above
    function megabytes(tiles) {
        var mb = tiles * TILE_MB, step = mb < 100 ? 5 : 10;
        return Math.max(step, Math.round(mb / step) * step);
    }

    // The text under each slider, from the page's own boxes (a percentage; Preload Tile Panning counts only while ticked)
    // On a small device (most: core.js's SMALL_DEVICE) the map goes no further than the cap, and the line says so
    function estimateText(kind, values, width, height, dpr, most) {
        var name = kind === "load_ahead" ? "load_ahead" : "keep_more_tiles";
        var cap = most && most[name] < values[name] ? " At most " + most[name] + "% on this device." : "";
        if (most) {
            values = {load_ahead_on: values.load_ahead_on, load_ahead: Math.min(values.load_ahead, most.load_ahead),
                keep_more_tiles: Math.min(values.keep_more_tiles, most.keep_more_tiles)};
        }
        return estimateOf(kind, values, width, height, dpr) + cap;
    }

    function estimateOf(kind, values, width, height, dpr) {
        var ahead = values.load_ahead_on ? values.load_ahead / 100 : 0;
        if (kind === "load_ahead") {
            return "Approximately " + megabytes(loadAheadTiles(width, height, dpr, values.load_ahead / 100)) +
                " MB more memory per layer, in a window of this size.";
        }
        return "Approximately " + megabytes(keepMoreTiles(width, height, dpr, values.keep_more_tiles / 100, ahead)) +
            " MB more memory per layer at most, in a window of this size.";
    }

    // Fills the estimates and keeps them up to date as a slider moves, a box or Preload Tile Panning's checkbox changes, or the
    // window is resized
    function addEstimates(page, win) {
        var lines = page.querySelectorAll("[data-estimate]");
        if (!lines.length) return;
        function value(name) {
            var input = page.querySelector("input[data-setting='" + name + "']");
            if (!input) return 0;
            if (input.type === "checkbox") return input.checked;
            var n = Number(input.value);
            if (!(n >= Number(input.min) && n <= Number(input.max))) n = Number(input.getAttribute("data-saved"));
            return n || 0;
        }
        function update() {
            var values = {load_ahead_on: value("load_ahead_on"), load_ahead: value("load_ahead"),
                keep_more_tiles: value("keep_more_tiles")};
            var dpr = win.devicePixelRatio || 1;
            each(lines, function (line) {
                line.textContent = estimateText(line.getAttribute("data-estimate"), values, win.innerWidth, win.innerHeight, dpr,
                    ui.smallDevice(win) ? ui.SMALL_DEVICE : null);
                line.hidden = false;
            });
        }
        update();
        page.addEventListener("input", update);
        page.addEventListener("change", update);
        win.addEventListener("resize", update);
    }

    // Themes > Sample does nothing: Enter in its text field doesn't submit, and its links don't change the page's hash
    // (which picks the category). Its dropdown and tooltip are Bootstrap's, when the page has them.
    function inertSample(page, win) {
        each(page.querySelectorAll(".tweakui-sample"), function (form) {
            form.addEventListener("submit", function (e) { e.preventDefault(); });
            form.addEventListener("click", function (e) {
                var link = e.target.closest ? e.target.closest("a") : null;
                if (link && form.contains(link)) e.preventDefault();
            });
            // Bootstrap's tooltip comes with WebODM's bundle, which loads after this script: set up on the first hover
            function tooltip(e) {
                var target = e.target.closest ? e.target.closest("[data-toggle=tooltip]") : null, $ = win.jQuery;
                if (!target || !$ || !$.fn || !$.fn.tooltip || $(target).data("bs.tooltip")) return;
                $(target).tooltip().tooltip("show");
            }
            form.addEventListener("mouseover", tooltip);
            form.addEventListener("focusin", tooltip);
        });
    }

    function start(doc, win) {
        var page = doc.getElementById("tweakui-settings");
        if (!page) return;
        showSection(page, win.location.hash);
        applyDepends(page);
        addPreviews(page, doc);
        addMore(page);
        addEstimates(page, win);
        inertSample(page, win);
        // A save that reloaded the page
        var store = storage(win);
        try {
            if (store && store.getItem(RELOADED)) {
                store.removeItem(RELOADED);
                setStatus(page, "Saved", false);
            }
        } catch (e) { /* no banner */ }
        win.addEventListener("hashchange", function () { showSection(page, win.location.hash); });
        // A radio button's group remembers its checked one, to put it back if the change is refused
        var checked = {};
        each(page.querySelectorAll("input[type=radio][data-setting]:checked"), function (input) {
            checked[input.name] = input;
        });
        function changed(input) {
            if (input.type === "number") {
                var number = numberOf(input);
                if (typeof number === "string") {
                    putBack(page, input);
                    setStatus(page, "Not saved: " + number, true);
                    return;
                }
                if (String(number) === input.getAttribute("data-saved")) return;
            }
            var previous = checked[input.name];
            if (input.type === "radio") checked[input.name] = input;
            applyDepends(page);
            save(page, input, win.fetch.bind(win), doc, win, previous).then(function () {
                if (input.type === "radio" && !input.checked && previous) checked[input.name] = previous;
            });
        }
        each(page.querySelectorAll("input[data-setting]"), function (input) {
            input.addEventListener("change", function () { changed(input); });
        });
        // A number setting's slider sets its box as it moves, and saves it when let go
        each(page.querySelectorAll("input[data-slider-of]"), function (slider) {
            var box = page.querySelector("input[data-setting='" + slider.getAttribute("data-slider-of") + "']");
            if (!box) return;
            slider.addEventListener("input", function () { box.value = sliderValue(slider); });
            slider.addEventListener("change", function () {
                box.value = sliderValue(slider);
                changed(box);
            });
        });
    }

    return {start: start, showSection: showSection, save: save, applyDepends: applyDepends,
        addPreviews: addPreviews, addMore: addMore, addEstimates: addEstimates, estimateText: estimateText,
        loadAheadTiles: loadAheadTiles, keepMoreTiles: keepMoreTiles, enlarge: enlarge, inertSample: inertSample, setStatus: setStatus, numberOf: numberOf};
});
