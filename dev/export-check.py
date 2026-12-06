"""Live check of 2D Map > Advanced Map Export through its API, against a running WebODM:

    python3 dev/export-check.py BASE USER PASSWORD OUTDIR [PROJECT TASK]

Turns the setting on for the account (and back as it was afterwards), and for each task with an orthophoto (or the
one given) runs a dry run, the unchanged case and exports in every format, whole and for an area and a circle, in
another CRS, at full size and 8x, turned (and a KMZ refusing a turn), a rectangle turned on the map (exactly its size,
the image turned with it), with the North Arrow, and one cancelled; each runs
on WebODM's worker, is polled through /api/workers/ and downloaded to OUTDIR. The previews (turned, north up, with
the North Arrow) are saved to OUTDIR as preview-*.png. Look at the files with dev/export-inspect.py. The `live-check` skill has the steps."""
import http.cookiejar
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

base, user, password, out = sys.argv[1:5]
os.makedirs(out, exist_ok=True)
jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def csrf():
    return next((c.value for c in jar if c.name == "csrftoken"), "")


def call(method, path, data=None, raw=False, form=None):
    headers = {"X-CSRFToken": csrf(), "Referer": base + "/"}
    body = None
    if form is not None:
        body = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif data is not None:
        body = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base + path, data=body, method=method, headers=headers)
    try:
        with opener.open(req, timeout=600) as res:
            content = res.read()
            return res.status, content if raw else json.loads(content or b"null")
    except urllib.error.HTTPError as e:
        content = e.read()
        try:
            return e.code, json.loads(content)
        except ValueError:
            return e.code, content[:200]


# WebODM's Windows app (single-user) logs in whoever opens /; elsewhere, the login form
opener.open(base + "/").read()
if not any(c.name == "sessionid" for c in jar):
    opener.open(base + "/login/").read()
    status, _ = call("POST", "/login/", form={"username": user, "password": password, "csrfmiddlewaretoken": csrf()},
                     raw=True)
status, settings = call("GET", "/api/plugins/tweakui/settings")
assert status == 200, (status, settings)
before = settings["ortho_export"]
print("setting before:", before)

if len(sys.argv) > 6:
    tasks = [(sys.argv[5], sys.argv[6], "Task")]
else:
    _s, projects = call("GET", "/api/projects/")
    tasks = []
    for p in projects:
        _s, ts = call("GET", "/api/projects/%s/tasks/" % p["id"])
        tasks += [(p["id"], t["id"], t["name"]) for t in ts if "orthophoto.tif" in t["available_assets"]]


def run(project, task, name, data, cancel_after=None):
    url = "/api/plugins/tweakui/export/%s/%s" % (project, task)
    started = time.time()
    status, res = call("POST", url, data)
    if status != 200 or "celery_task_id" not in res:
        print("  %-38s %s %s" % (name, status, res))
        return
    job = res["celery_task_id"]
    if cancel_after is not None:
        time.sleep(cancel_after)
        print("  cancel:", call("POST", "/api/workers/cancel/" + job))
    seen = []
    while True:
        _s, check = call("GET", "/api/workers/check/" + job)
        if check.get("progress") is not None:
            seen.append(check["progress"])
        if check.get("ready") or check.get("error"):
            break
        if time.time() - started > 900:
            print("  %-38s gave up waiting" % name)
            return
        time.sleep(0.5)
    took = time.time() - started
    if check.get("error"):
        print("  %-38s error after %.1fs: %s (progress seen %s)" % (name, took, check["error"], seen[-3:]))
        return
    status, content = call("GET", "/api/workers/get/%s?filename=%s" % (job, res["filename"]), raw=True)
    path = os.path.join(out, "%s-%s" % (name, res["filename"]))
    with open(path, "wb") as f:
        f.write(content)
    print("  %-38s %.1fs  %s  %d bytes  progress %s" % (name, took, res["filename"], len(content), seen[-4:]))


try:
    print("PATCH on:", call("PATCH", "/api/plugins/tweakui/settings", {"ortho_export": True})[0])
    for project, task, tname in tasks:
        url = "/api/plugins/tweakui/export/%s/%s" % (project, task)
        status, info = call("GET", url)
        print("%s %s: %s" % (tname, status, {k: info.get(k) for k in ("width", "height", "resolution", "rgb")}
                             if status == 200 else info))
        if status != 200:
            continue
        _s, t = call("GET", "/api/projects/%s/tasks/%s/" % (project, task))
        w, s, e, n = t["extent"]
        area = {"type": "Polygon", "coordinates": [[[w + (e - w) * fx, s + (n - s) * fy] for fx, fy in
                                                     ((0.3, 0.3), (0.7, 0.3), (0.7, 0.7), (0.3, 0.7), (0.3, 0.3))]]}
        circle = {"type": "Polygon", "coordinates": [[[w + (e - w) * (0.5 + 0.2 * math.cos(a / 32.0 * 2 * math.pi)),
                                                       s + (n - s) * (0.5 + 0.2 * math.sin(a / 32.0 * 2 * math.pi))]
                                                      for a in [*range(32), 0]]]}
        print("  dry run 8x png:", call("POST", url, {"scale": 8, "format": "png", "dry_run": True})[1])
        print("  unchanged:", call("POST", url, {})[1])
        if not info["rgb"]:
            print("  png on non-RGB:", call("POST", url, {"format": "png", "dry_run": True}))
            run(project, task, "raw-2x", {"scale": 2, "format": "gtiff-raw"})
            run(project, task, "raw-area", {"area": area, "format": "gtiff-raw"})
            run(project, task, "raw-turned30-2x", {"scale": 2, "format": "gtiff-raw", "turn": 30})
            continue
        for fmt in ("gtiff-raw", "gtiff-cad", "jpg", "png", "kmz"):
            run(project, task, fmt + "-4x", {"scale": 4, "format": fmt})
        run(project, task, "png-circle-transparent", {"area": circle, "format": "png", "background": "transparent"})
        run(project, task, "cad-area-full", {"area": area, "format": "gtiff-cad"})
        run(project, task, "raw-ftUS-2x", {"scale": 2, "epsg": 3435, "format": "gtiff-raw"})
        run(project, task, "cad-whole-1x", {"format": "gtiff-cad"})
        run(project, task, "cad-whole-8x", {"scale": 8, "format": "gtiff-cad"})
        run(project, task, "raw-turned30-2x", {"scale": 2, "format": "gtiff-raw", "turn": 30})
        run(project, task, "cad-turned30-4x", {"scale": 4, "format": "gtiff-cad", "turn": 30})
        run(project, task, "png-area-turned-45", {"area": area, "format": "png", "turn": -45})
        run(project, task, "png-turned30-arrow-4x", {"scale": 4, "format": "png", "turn": 30, "north_arrow": True})
        run(project, task, "jpg-area-arrow", {"area": area, "format": "jpg", "north_arrow": True})
        # A rectangle drawn from the area's middle, 20 x 12 m, turned 25 degrees clockwise on the map: 400 x 240 px
        rect = {"corner": [w + (e - w) * 0.5, s + (n - s) * 0.5], "width": 20, "height": -12, "angle": 335}
        print("  turned rectangle:", {k: v for k, v in call("POST", url, {"area": area, "rect": rect, "resolution": 0.05,
                                                                          "format": "png", "dry_run": True})[1].items()
                                       if k in ("width", "height", "turn", "rect_turn", "ground", "filename")})
        run(project, task, "png-rect-turned", {"area": area, "rect": rect, "resolution": 0.05, "format": "png",
                                               "north_arrow": True})
        print("  north_arrow not a bool:", call("POST", url, {"format": "png", "north_arrow": "yes", "dry_run": True}))
        for name, body in (("north-up", {"format": "png"}), ("turned30-arrow", {"format": "png", "turn": 30, "north_arrow": True}),
                           ("area-turned-45", {"area": area, "format": "png", "turn": -45})):
            started = time.time()
            status, png = call("POST", url, {**body, "preview": True}, raw=True)
            print(f"  preview {name}: {status}, {len(png or b'')} bytes, {time.time() - started:.2f} s")
            if status == 200:
                with open(os.path.join(out, f"preview-{task[:8]}-{name}.png"), "wb") as f:
                    f.write(png)
        print("  kmz turned:", call("POST", url, {"format": "kmz", "turn": 30, "dry_run": True}))
        if "dsm.tif" in t["available_assets"]:
            run(project, task, "dsm-png-turned30-4x", {"layer": "dsm", "format": "png", "scale": 4, "turn": 30})
        run(project, task, "cad-whole-1x-cancelled", {"format": "gtiff-cad"}, cancel_after=1.0)
finally:
    status, now = call("PATCH", "/api/plugins/tweakui/settings", {"ortho_export": before})
    print("setting restored:", status, now.get("ortho_export") if isinstance(now, dict) else now)
