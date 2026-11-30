"""
2D Map > Advanced Orthophoto Export: a task's orthophoto, whole or the area of a polygon, at a chosen resolution, CRS
and format, made by a job on WebODM's worker (run_function_async) and downloaded through WebODM's /api/workers/.

describe(task) is what the Export dialog shows; plan(task, data) checks a request and works out the output (its CRS,
extent, resolution and size); start(task, plan) starts the job, or answers WebODM's own download when nothing would
change. make(job) is the job: self-contained (its imports inside), since run_function_async sends its source to the
worker.

The output's pixels line up with the orthophoto's when it stays in the task's CRS (so a downscaled export's pixels
cover whole pixels of the original), and with multiples of the resolution in another CRS (gdalwarp's -tap), so two
exports of one place overlay exactly. Downscaling averages pixels; full size keeps them (nearest).
"""
import json
import math
import os
import re
import shutil
import uuid

from django.conf import settings as django_settings
from osgeo import gdal, ogr, osr

# Each format and its file's extension
FORMATS = {"gtiff-raw": "tif", "gtiff-cad": "tif", "jpg": "jpg", "png": "png", "kmz": "kmz"}
# The formats that take the orthophoto's red, green and blue (8-bit) and lay them on a background
RGB_FORMATS = ("gtiff-cad", "jpg", "png", "kmz")
BACKGROUNDS = ("white", "transparent")
# An area's points at most (a drawn polygon, a circle sent as one)
MAX_POINTS = 1000
# JPEG's width and height are 16-bit fields (WebODM refuses the same)
JPEG_LIMIT = 65000
# A GeoTIFF (CAD) is a classic TIFF (no BigTIFF, which CAD may not read): 4 GB at most, counted uncompressed
CAD_LIMIT = 4 * 1024 ** 3
# How much smaller than full size at most
MAX_SCALE = 1000
# A GDAL run's deadline: this, plus a second for each PIXELS_PER_SECOND of output (only to stop a hung tool)
DEADLINE_BASE = 600
PIXELS_PER_SECOND = 250000
# How long the Export dialog waits on a job beyond its deadline (the worker's queue) before it gives up on it (a
# restarted worker loses a job, and WebODM's check then never says it's ready)
QUEUE_ALLOWANCE = 300
UNITS_NAMES = {"m": "metres", "ftUS": "US survey feet", "ft": "feet", "deg": "degrees"}


class ExportError(ValueError):
    """A request the export can't do, with a sentence the dialog shows"""


class NoOrthophoto(ExportError):
    pass


class Outside(ExportError):
    """The area misses the orthophoto or the task's crop (in a several-task export, that task is left out)"""


def _srs(definition=None, epsg=None):
    srs = osr.SpatialReference()
    if epsg is not None and srs.ImportFromEPSG(epsg) != 0:
        return None
    if epsg is None and definition and srs.ImportFromWkt(definition) != 0:
        return None
    # Longitude first, as GeoJSON and Leaflet have it (GDAL 3 otherwise follows EPSG:4326's latitude first)
    srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return srs


def _wgs84():
    return _srs(epsg=4326)


def raster_path(task):
    from app.api.tiler import get_raster_path
    path = get_raster_path(task, "orthophoto")
    if not path or not os.path.isfile(path):
        raise NoOrthophoto("This task has no orthophoto")
    return path


def _open(task):
    path = raster_path(task)
    ds = gdal.Open(path)
    if ds is None:
        raise NoOrthophoto("The orthophoto can't be read")
    srs = _srs(ds.GetProjection())
    if srs is None or not ds.GetProjection():
        raise ExportError("The orthophoto is not georeferenced")
    return path, ds, srs


def units(srs):
    """The units of a CRS: "m", "ftUS", "ft", "deg", or the name GDAL gives"""
    if srs.IsGeographic():
        return "deg"
    name = (srs.GetLinearUnitsName() or "").lower()
    if "us survey" in name:
        return "ftUS"
    if "foot" in name or "feet" in name:
        return "ft"
    if name.startswith("met") or name == "m":
        return "m"
    return name


def _epsg_of(srs):
    code = srs.GetAuthorityCode(None)
    if code and (srs.GetAuthorityName(None) or "").upper() == "EPSG":
        return int(code)
    if srs.AutoIdentifyEPSG() == 0:
        code = srs.GetAuthorityCode(None)
        return int(code) if code else None
    return None


def _crs(srs):
    epsg = _epsg_of(srs)
    return {"epsg": epsg, "name": srs.GetName(), "wkt": None if epsg else srs.ExportToWkt(),
            "units": units(srs)}


def _bands(ds):
    return [{"type": gdal.GetDataTypeName(ds.GetRasterBand(i).DataType),
             "color": gdal.GetColorInterpretationName(ds.GetRasterBand(i).GetColorInterpretation()).lower()}
            for i in range(1, ds.RasterCount + 1)]


def _rgb_bands(bands):
    """The 1-based indexes of the red, green, blue and alpha bands (alpha None without one), or None when the
    orthophoto has no 8-bit red, green and blue (multispectral, thermal)"""
    colors = [b["color"] for b in bands]
    found = []
    for color in ("red", "green", "blue"):
        if color not in colors or bands[colors.index(color)]["type"] != "Byte":
            return None
        found.append(colors.index(color) + 1)
    found.append(colors.index("alpha") + 1 if "alpha" in colors else None)
    return found


def describe(task):
    """GET: the task's name, the orthophoto's size, resolution, CRS and bands, and whether the RGB formats can take
    it"""
    _path, ds, srs = _open(task)
    gt = ds.GetGeoTransform()
    bands = _bands(ds)
    return {"name": task.name or "", "width": ds.RasterXSize, "height": ds.RasterYSize, "resolution": abs(gt[1]),
            "resolution_y": abs(gt[5]), "crs": _crs(srs),
            "bands": bands, "rgb": _rgb_bands(bands) is not None, "crop": task.crop is not None,
            "formats": list(FORMATS), "rgb_formats": list(RGB_FORMATS)}


def _crop_json(crop):
    """The task's crop as GeoJSON: a GEOS polygon in WebODM 3.3.2, a GeoJSON geometry in 4.0.0. From the GEOS
    polygon's WKT, longitude first: its .json goes through GDAL 3, which writes EPSG:4326 latitude first"""
    if crop is None:
        return None
    if hasattr(crop, "wkt"):
        geom = ogr.CreateGeometryFromWkt(crop.wkt)
        return geom.ExportToJson() if geom is not None else None
    return json.dumps(crop)


def _polygon(value, what):
    """A GeoJSON Polygon (or a Feature of one) in EPSG:4326 as an OGR geometry, checked"""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            raise ExportError("The %s is not GeoJSON" % what)
    if isinstance(value, dict) and value.get("type") == "Feature":
        value = value.get("geometry")
    if not isinstance(value, dict) or value.get("type") != "Polygon":
        raise ExportError("The %s must be a GeoJSON Polygon" % what)
    rings = value.get("coordinates")
    if not isinstance(rings, list) or not rings or not all(isinstance(r, list) for r in rings):
        raise ExportError("The %s has no points" % what)
    if sum(len(r) for r in rings) > MAX_POINTS:
        raise ExportError("The %s has more than %d points" % (what, MAX_POINTS))
    for ring in rings:
        for point in ring:
            if (not isinstance(point, list) or len(point) < 2
                    or not all(isinstance(c, (int, float)) and not isinstance(c, bool) for c in point[:2])):
                raise ExportError("The %s has a point that is not a longitude and latitude" % what)
            if not (-180 <= point[0] <= 180 and -90 <= point[1] <= 90):
                raise ExportError("The %s has a point outside longitude -180 to 180, latitude -90 to 90" % what)
    geom = ogr.CreateGeometryFromJson(json.dumps(value))
    if geom is None or geom.IsEmpty() or geom.GetArea() <= 0:
        raise ExportError("The %s is empty" % what)
    if not geom.IsValid():
        raise ExportError("The %s crosses itself" % what)
    geom.AssignSpatialReference(_wgs84())
    return geom


def _number(data, name, minimum=None):
    value = data.get(name)
    if value is None or value == "":
        return None
    try:
        value = float(value)
    except (TypeError, ValueError):
        raise ExportError("%s must be a number" % name.capitalize())
    if not math.isfinite(value) or (minimum is not None and value < minimum):
        raise ExportError("%s must be at least %g" % (name.capitalize(), minimum))
    return value


def _footprint(ds):
    """The orthophoto's rectangle, in its CRS"""
    gt = ds.GetGeoTransform()
    x0, y0 = gt[0], gt[3]
    x1, y1 = x0 + gt[1] * ds.RasterXSize, y0 + gt[5] * ds.RasterYSize
    ring = ogr.Geometry(ogr.wkbLinearRing)
    for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)):
        ring.AddPoint_2D(x, y)
    poly = ogr.Geometry(ogr.wkbPolygon)
    poly.AddGeometry(ring)
    return poly


def _snap(extent, xres, yres, origin=None):
    """An extent widened to whole pixels (xres by yres): on the grid through origin (x, y), else on multiples of the
    resolution"""
    ox, oy = origin or (0.0, 0.0)
    xmin, ymin, xmax, ymax = extent
    # A hair's tolerance, so an edge already on the grid isn't pushed a pixel out by rounding
    ex, ey = xres * 1e-6, yres * 1e-6
    xmin = ox + math.floor((xmin - ox + ex) / xres) * xres
    xmax = ox + math.ceil((xmax - ox - ex) / xres) * xres
    ymin = oy + math.floor((ymin - oy + ey) / yres) * yres
    ymax = oy + math.ceil((ymax - oy - ey) / yres) * yres
    return xmin, ymin, max(xmax, xmin + xres), max(ymax, ymin + yres)


def resolution_label(res, unit):
    """The resolution for a file's name: 8cm, 1.5m, 0.25ft; nothing in degrees"""
    if unit == "m":
        return "%gcm" % round(res * 100, 1) if res < 1 else "%gm" % round(res, 2)
    if unit in ("ft", "ftUS"):
        return "%gft" % round(res, 3)
    return ""


def _bytes_per_pixel(ds, fmt, background):
    if fmt in RGB_FORMATS:
        return 4 if background == "transparent" and fmt != "jpg" else 3
    return sum(gdal.GetDataTypeSize(ds.GetRasterBand(i).DataType) // 8 for i in range(1, ds.RasterCount + 1))


def tmp_folder():
    return django_settings.MEDIA_TMP


def plan(task, data, grid=None):
    """Checks a request (area, scale or resolution, epsg, format, background) and works out the output: a dict of
    what the dialog shows (width, height, resolution, units, crs, estimated_bytes, filename), whether nothing would
    change (unchanged), the output's pixel grid (grid: srs, res, res_y, origin), and the job for make(). With a
    grid (another task's, in a several-task export), the output is on that grid: its CRS, resolution and origin"""
    if not isinstance(data, dict):
        raise ExportError("Expected an object")
    path, ds, src_srs = _open(task)

    fmt = data.get("format") or "gtiff-raw"
    if fmt not in FORMATS:
        raise ExportError("Unknown format: %s" % fmt)
    background = data.get("background") or "white"
    if background not in BACKGROUNDS:
        raise ExportError("Background must be white or transparent")
    if fmt == "jpg":
        background = "white"

    bands = _bands(ds)
    rgb = _rgb_bands(bands)
    if fmt in RGB_FORMATS and rgb is None:
        raise ExportError("This orthophoto has no 8-bit red, green and blue bands: export it as GeoTIFF (Raw)")

    epsg = data.get("epsg")
    if grid is not None:
        dst_srs = _srs(grid["srs"])
        epsg = _epsg_of(dst_srs)
    elif epsg in (None, ""):
        dst_srs = src_srs
        epsg = None
    else:
        try:
            epsg = int(epsg)
        except (TypeError, ValueError):
            raise ExportError("EPSG must be a whole number")
        dst_srs = _srs(epsg=epsg) if epsg > 0 else None
        if dst_srs is None:
            raise ExportError("Unknown EPSG code: %s" % epsg)
    same_crs = bool(dst_srs.IsSame(src_srs))

    scale = _number(data, "scale", 1)
    resolution = _number(data, "resolution")
    if resolution is not None and resolution <= 0:
        raise ExportError("Resolution must be more than 0")
    if scale is not None and scale > MAX_SCALE:
        raise ExportError("Scale must be at most %d" % MAX_SCALE)

    # The full-size resolution in the output's CRS, and the whole orthophoto's extent there
    gt = ds.GetGeoTransform()
    if same_crs:
        native, native_y = abs(gt[1]), abs(gt[5])
        whole = (gt[0], gt[3] + gt[5] * ds.RasterYSize, gt[0] + gt[1] * ds.RasterXSize, gt[3])
    else:
        warped = gdal.Warp("", ds, format="VRT", dstSRS=dst_srs.ExportToWkt())
        if warped is None:
            raise ExportError("The orthophoto can't be carried into EPSG:%s" % epsg)
        wgt = warped.GetGeoTransform()
        native, native_y = abs(wgt[1]), abs(wgt[5])
        whole = (wgt[0], wgt[3] + wgt[5] * warped.RasterYSize, wgt[0] + wgt[1] * warped.RasterXSize, wgt[3])
        warped = None

    if grid is not None:
        res = grid["res"]
    elif resolution is not None:
        res = resolution
    else:
        res = native * (scale or 1)
    if grid is not None:
        # Another task's grid: whatever this orthophoto's own resolution, the same pixels as the others
        full_size = abs(res - native) <= native * 0.001 and abs(grid["res_y"] - native_y) <= native_y * 0.001
        res_y = grid["res_y"]
    elif res < native * 0.999:
        raise ExportError("That is finer than the orthophoto's own %g %s: full size is the most"
                          % (native, UNITS_NAMES.get(units(dst_srs), units(dst_srs))))
    if grid is None and res > native * MAX_SCALE * 1.001:
        raise ExportError("That is more than %d times smaller than full size" % MAX_SCALE)
    if grid is None:
        full_size = res <= native * 1.001
        # Full size keeps the orthophoto's pixels, square or not; smaller is square
        res_y = native_y if full_size else res
        if full_size:
            res = native

    # The cut: the area and the task's crop, where both are
    area = data.get("area")
    area_geom = _polygon(area, "area") if area not in (None, "", {}) else None
    crop_json = _crop_json(task.crop)
    crop_geom = None
    if crop_json:
        # A crop that can't be read refuses the export rather than export more than the task shows
        crop_geom = _polygon(crop_json, "task's crop")
    cut = area_geom
    if crop_geom is not None:
        cut = crop_geom if cut is None else cut.Intersection(crop_geom)
        if cut is None or cut.IsEmpty():
            raise Outside("The area is outside the task's crop")
        cut.AssignSpatialReference(_wgs84())

    extent = whole
    if cut is not None:
        in_src = cut.Clone()
        if in_src.TransformTo(src_srs) != 0:
            raise ExportError("The area can't be carried into the orthophoto's CRS")
        inside = in_src.Intersection(_footprint(ds))
        if inside is None or inside.IsEmpty() or inside.GetArea() <= 0:
            raise Outside("The area is outside the orthophoto")
        inside.AssignSpatialReference(src_srs)
        if not same_crs:
            inside.Segmentize(max(native * 10, 1e-9))
            if inside.TransformTo(dst_srs) != 0:
                raise ExportError("The area can't be carried into EPSG:%s" % epsg)
        xmin, xmax, ymin, ymax = inside.GetEnvelope()
        extent = (max(xmin, whole[0]), max(ymin, whole[1]), min(xmax, whole[2]), min(ymax, whole[3]))

    if grid is not None:
        origin = tuple(grid["origin"]) if grid["origin"] else None
    else:
        origin = (gt[0], gt[3]) if same_crs else None
    te = _snap(extent, res, res_y, origin)
    width = round((te[2] - te[0]) / res)
    height = round((te[3] - te[1]) / res_y)
    unit = units(dst_srs)
    estimated = width * height * _bytes_per_pixel(ds, fmt, background)

    if fmt == "jpg" and max(width, height) > JPEG_LIMIT:
        raise ExportError("%d x %d px is too large for JPEG (%d px a side at most): choose a lower resolution or "
                          "another format" % (width, height, JPEG_LIMIT))
    if fmt == "gtiff-cad" and estimated > CAD_LIMIT:
        raise ExportError("That is over 4 GB, too large for a GeoTIFF (CAD): choose a lower resolution or GeoTIFF "
                          "(Raw)")
    folder = tmp_folder()
    os.makedirs(folder, exist_ok=True)
    # The RGB formats write the image twice on the way (warped, then laid on the background)
    needed = estimated * (2 if fmt in RGB_FORMATS else 1)
    if needed > shutil.disk_usage(folder).free:
        raise ExportError("The server hasn't the disk space for this export (about %s needed): choose a lower "
                          "resolution or a smaller area" % _size(needed))

    from app.api.common import get_asset_download_filename
    name = get_asset_download_filename(task, "orthophoto")
    if area_geom is not None:
        name += "-area"
    label = resolution_label(res, unit)
    if label and not full_size:
        name += "-" + label
    zipped = area_geom is not None or fmt in ("jpg", "png")
    filename = name + "." + ("zip" if zipped else FORMATS[fmt])

    unchanged = (grid is None and area_geom is None and crop_geom is None and fmt == "gtiff-raw" and full_size
                 and same_crs)
    deadline = DEADLINE_BASE + width * height // PIXELS_PER_SECOND
    limit = getattr(django_settings, "WORKERS_MAX_TIME_LIMIT", None)
    if limit:
        deadline = min(deadline, max(int(limit) - 30, 30))

    float_type = any(b["type"].startswith("Float") for b in bands)
    job = {
        "source": path, "folder": os.path.join(folder, "tweakui-export-%s" % uuid.uuid4().hex), "name": name,
        "title": task.name or "Orthophoto", "format": fmt, "background": background, "srs": dst_srs.ExportToWkt(),
        "te": list(te), "tr": [res, res_y], "resampling": "near" if full_size else "average",
        "cutline": cut.ExportToJson() if cut is not None else None,
        "boundary": area_geom.Intersection(crop_geom).ExportToJson() if area_geom is not None and crop_geom is not None
        else (area_geom.ExportToJson() if area_geom is not None else None),
        "rgb_bands": rgb if fmt in RGB_FORMATS else None, "predictor": 3 if float_type else 2,
        "zip": zipped, "deadline": deadline, "task": str(task.id),
    }
    crs = _crs(dst_srs)
    out_grid = {"srs": dst_srs.ExportToWkt(), "res": res, "res_y": res_y, "origin": list(origin) if origin else None}
    return {"width": width, "height": height, "resolution": res, "resolution_y": res_y, "units": unit, "crs": crs,
            "full_size": full_size, "estimated_bytes": estimated, "filename": filename, "format": fmt,
            "unchanged": unchanged, "needed": needed, "grid": out_grid, "area": area_geom is not None,
            "label": label if not full_size else "", "job": job}


def _size(n):
    for unit in ("bytes", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return ("%d %s" if unit == "bytes" else "%.1f %s") % (n, unit)
        n /= 1024.0
    return "%d" % n


# The most tasks one export takes
MAX_TASKS = 20


def _slug(name):
    """A name for a file, as WebODM names its downloads (get_asset_download_filename)"""
    name = re.sub(r"[^0-9a-zA-Z-_]+", "", (name or "").replace(" ", "-").replace("/", "-"))
    return re.sub(r"-[-]+", "-", name).strip("-")


def plan_many(project, tasks, data):
    """Several tasks of a project in one export, one zip: the first task that the area doesn't miss sets the CRS
    and pixel grid (its own CRS or the chosen EPSG, its full-size resolution times the scale, or the resolution
    given, its grid's origin) and every other task is on that grid, so their files overlay pixel for pixel. A task
    the area misses is left out and listed (missed). A refusal names its task"""
    if not tasks:
        raise ExportError("Choose at least one task")
    if len(tasks) > MAX_TASKS:
        raise ExportError("At most %d tasks in one export" % MAX_TASKS)
    parts, missed, grid = [], [], None
    for task in tasks:
        try:
            p = plan(task, data, grid=grid)
        except Outside as e:
            missed.append({"task": task.name or str(task.id), "reason": str(e)})
            continue
        except ExportError as e:
            raise ExportError("%s: %s" % (task.name or task.id, e))
        if grid is None:
            grid = p["grid"]
        parts.append(p)
    if not parts:
        raise Outside("The area is outside every task's orthophoto")
    first = parts[0]
    needed = sum(p["needed"] for p in parts)
    if needed > shutil.disk_usage(tmp_folder()).free:
        raise ExportError("The server hasn't the disk space for this export (about %s needed): choose a lower "
                          "resolution or a smaller area" % _size(needed))
    # Each task's file named after its task (twice the same name: numbered)
    seen = {}
    for p in parts:
        base = p["job"]["name"]
        seen[base] = seen.get(base, 0) + 1
        if seen[base] > 1:
            p["job"]["name"] = "%s-%d" % (base, seen[base])
            p["filename"] = p["job"]["name"] + p["filename"][len(base):]
    name = (_slug(project.name) or "project") + "-orthophoto" + ("-area" if first["area"] else "")
    if first["label"]:
        name += "-" + first["label"]
    folder = os.path.join(tmp_folder(), "tweakui-export-%s" % uuid.uuid4().hex)
    job = {"folder": folder, "name": name, "zip": True, "deadline": sum(p["job"]["deadline"] for p in parts),
           "boundary": first["job"]["boundary"], "srs": first["job"]["srs"],
           "missed": ["%s: %s" % (m["task"], m["reason"]) for m in missed],
           "parts": [dict(p["job"], folder=None, zip=False, boundary=None) for p in parts]}
    return {"parts": [dict(summary(p), task=p["job"]["task"]) for p in parts], "missed": missed, "filename": name + ".zip", "estimated_bytes": sum(p["estimated_bytes"] for p in parts),
            "resolution": first["resolution"], "resolution_y": first["resolution_y"], "units": first["units"],
            "crs": first["crs"], "format": first["format"], "job": job}


def summary_many(p):
    """What the dialog shows of a several-task plan (dry_run)"""
    return {k: p[k] for k in ("parts", "missed", "filename", "estimated_bytes", "resolution", "resolution_y", "units",
                              "crs", "format")}


def start_many(p):
    """Starts a several-task job: {celery_task_id, filename, deadline}"""
    from app.plugins.worker import run_function_async
    result = run_function_async(make, p["job"], with_progress=True, with_cancel=True)
    return {"celery_task_id": result.task_id, "filename": p["filename"], "deadline": p["job"]["deadline"] + QUEUE_ALLOWANCE}


def summary(p):
    """What the dialog shows of a plan (dry_run)"""
    return {k: p[k] for k in ("width", "height", "resolution", "resolution_y", "units", "crs", "full_size", "estimated_bytes",
                              "filename", "format", "unchanged")}


def start(task, p):
    """Starts the job: {celery_task_id, filename, deadline} (deadline: how many seconds the dialog waits on it);
    or, when nothing would change, {url, filename} to WebODM's own download of the orthophoto, as WebODM's export
    does"""
    if p["unchanged"]:
        return {"url": "/api/projects/%s/tasks/%s/download/orthophoto.tif" % (task.project_id, task.id),
                "filename": p["filename"]}
    from app.plugins.worker import run_function_async
    result = run_function_async(make, p["job"], with_progress=True, with_cancel=True)
    return {"celery_task_id": result.task_id, "filename": p["filename"],
            "deadline": p["job"]["deadline"] + QUEUE_ALLOWANCE}


def make(job, progress_callback=None, should_cancel=None):
    """The export, on WebODM's worker: the GDAL tools and rasterio in a folder of MEDIA_TMP; answers {'file': path},
    or {'error': sentence} with the folder removed. Self-contained: run_function_async sends this function's source
    to the worker, so everything it uses is imported or defined here. Every GDAL run has a deadline (SIGTERM, then
    SIGKILL 10 s later) and is stopped when the job is cancelled; WebODM deletes the folder after 24 hours"""
    import errno
    import json
    import logging
    import os
    import re
    import shutil
    import subprocess
    import threading
    import time
    import zipfile

    import numpy as np
    import rasterio
    from osgeo import osr
    from rasterio.enums import ColorInterp
    from rasterio.windows import Window

    log = logging.getLogger("app.logger")

    class Stop(Exception):
        pass

    class ToolFailed(Exception):
        pass

    folder = job["folder"]
    # A several-task export's parts (each a task's file, in a folder of its own), or the one task's
    parts = job.get("parts") or [job]
    several = "parts" in job
    current = {"source": parts[0]["source"], "title": ""}
    deadline = time.time() + job["deadline"]
    progress_state = {"last": 0.0, "perc": -1}

    def cancelled():
        if should_cancel is None:
            return False
        try:
            return bool(should_cancel())
        except Exception:
            log.warning("TweakUI export: can't read whether the job is cancelled", exc_info=True)
            return False

    def check():
        if cancelled():
            raise Stop("Cancelled")
        if time.time() > deadline:
            raise Stop("The export took too long and was stopped")

    def progress(status, perc, last=False):
        # At most once a second, but the last; never after a cancel (WebODM's cancel is a state a progress update
        # would replace)
        now = time.time()
        perc = int(perc)
        if progress_callback is None or perc == progress_state["perc"]:
            return
        if not last and now - progress_state["last"] < 1:
            return
        if cancelled():
            return
        progress_state.update(last=now, perc=perc)
        try:
            progress_callback(status, perc)
        except Exception:
            log.warning("TweakUI export: a progress update failed", exc_info=True)

    def stop(proc):
        if proc.poll() is not None:
            return
        proc.terminate()
        try:
            proc.wait(job.get("grace", 10))
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(10)

    def run(args, status, start, span, cwd):
        """A GDAL tool, its progress (0...10...20... on its output) mapped to start..start+span"""
        proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=cwd)
        out, err = [], []

        def read(stream, into):
            for chunk in iter(lambda: stream.read1(256) if hasattr(stream, "read1") else stream.read(256), b""):
                into.append(chunk)

        readers = [threading.Thread(target=read, args=(proc.stdout, out), daemon=True),
                   threading.Thread(target=read, args=(proc.stderr, err), daemon=True)]
        for t in readers:
            t.start()
        try:
            while proc.poll() is None:
                check()
                found = re.findall(rb"(\d+)(?:\.\.\.| - done)", b"".join(out[-8:]))
                if found:
                    progress(status, start + span * min(int(found[-1]), 100) / 100.0)
                time.sleep(0.25)
        except BaseException:
            stop(proc)
            raise
        finally:
            for t in readers:
                t.join(5)
        if proc.returncode != 0:
            lines = [line.strip() for line in b"".join(err).decode("utf-8", "replace").splitlines() if line.strip()]
            detail = " ".join(lines[-3:]) or "no message"
            raise ToolFailed("%s failed (exit code %s): %s" % (os.path.basename(args[0]), proc.returncode, detail))

    def composite(warped, target, transparent, cad, start, span):
        """The warped RGBA laid on white (RGB), or kept RGBA (transparent), window by window"""
        with rasterio.open(warped) as src:
            profile = {"driver": "GTiff", "width": src.width, "height": src.height, "count": 4 if transparent else 3,
                       "dtype": "uint8", "crs": src.crs, "transform": src.transform, "compress": "deflate",
                       "predictor": 2, "photometric": "RGB"}
            if cad:
                profile.update(tiled=False, blockysize=16, BIGTIFF="NO")
            else:
                profile.update(tiled=True, blockxsize=512, blockysize=512, BIGTIFF="IF_SAFER")
            rows = 512
            with rasterio.open(target, "w", **profile) as dst:
                for row in range(0, src.height, rows):
                    check()
                    window = Window(0, row, src.width, min(rows, src.height - row))
                    data = src.read(window=window)
                    rgb = data[:3].astype(np.float32)
                    alpha = data[3].astype(np.float32) / 255.0 if src.count > 3 else np.ones(rgb.shape[1:], np.float32)
                    if transparent:
                        dst.write(np.concatenate([data[:3], (alpha * 255 + 0.5).astype(np.uint8)[None]]), window=window)
                    else:
                        laid = rgb * alpha + 255.0 * (1.0 - alpha)
                        dst.write(np.clip(laid + 0.5, 0, 255).astype(np.uint8), window=window)
                    progress("Laying on the background", start + span * min(row + rows, src.height) / float(src.height))
                if transparent:
                    dst.colorinterp = [ColorInterp.red, ColorInterp.green, ColorInterp.blue, ColorInterp.alpha]
                else:
                    dst.colorinterp = [ColorInterp.red, ColorInterp.green, ColorInterp.blue]

    def esri_wkt(wkt):
        srs = osr.SpatialReference()
        srs.ImportFromWkt(wkt)
        srs.MorphToESRI()
        return srs.ExportToWkt()

    def one(part, where, start, span):
        """A task's file (and its world file, .prj, GDAL's sidecar) in where: [(path, name in the zip)]"""
        def at(a, b):
            return start + span * a / 100.0, span * b / 100.0

        os.makedirs(where, exist_ok=True)
        fmt, source, name = part["format"], part["source"], part["name"]
        with open(os.path.join(where, "srs.wkt"), "w", encoding="utf-8") as f:
            f.write(part["srs"])
        te = part["te"]
        common = ["-overwrite", "-t_srs", "srs.wkt", "-te"] + ["%.12g" % v for v in te] + [
            "-tr", "%.12g" % part["tr"][0], "%.12g" % part["tr"][1], "-r", part["resampling"],
            "-wo", "NUM_THREADS=ALL_CPUS", "--config", "GDAL_CACHEMAX", "25%"]
        if part["cutline"]:
            with open(os.path.join(where, "cutline.geojson"), "w", encoding="utf-8") as f:
                json.dump({"type": "FeatureCollection", "features": [
                    {"type": "Feature", "properties": {}, "geometry": json.loads(part["cutline"])}]}, f)
            common += ["-cutline", "cutline.geojson"]

        files = []
        if fmt == "gtiff-raw":
            main = name + ".tif"
            run(["gdalwarp"] + common + ["-co", "COMPRESS=DEFLATE", "-co", "PREDICTOR=%d" % part["predictor"],
                                         "-co", "TILED=YES", "-co", "BIGTIFF=IF_SAFER", source, main],
                "Exporting", *at(0, 100), cwd=where)
            files.append(main)
        else:
            r, g, b, a = part["rgb_bands"]
            select = ["gdal_translate", "-of", "VRT", "-b", str(r), "-b", str(g), "-b", str(b)]
            if a:
                select += ["-b", str(a)]
            run(select + [source, "bands.vrt"], "Preparing", *at(0, 1), cwd=where)
            run(["gdalwarp"] + common + ([] if a else ["-dstalpha"]) + [
                "-co", "COMPRESS=DEFLATE", "-co", "TILED=YES", "-co", "BIGTIFF=IF_SAFER", "bands.vrt", "warped.tif"],
                "Exporting", *at(1, 65), cwd=where)
            transparent = part["background"] == "transparent" and fmt != "jpg"
            cad = fmt == "gtiff-cad"
            image = name + ".tif" if cad else "image.tif"
            composite(os.path.join(where, "warped.tif"), os.path.join(where, image), transparent, cad, *at(66, 22))
            os.remove(os.path.join(where, "warped.tif"))
            if cad:
                files.append(image)
            elif fmt in ("jpg", "png"):
                main = name + "." + fmt
                options = ["-co", "QUALITY=90"] if fmt == "jpg" else []
                run(["gdal_translate", "-of", "JPEG" if fmt == "jpg" else "PNG", "-co", "WORLDFILE=YES"] + options
                    + [image, main], "Writing the %s" % fmt.upper(), *at(88, 12), cwd=where)
                world = name + (".jgw" if fmt == "jpg" else ".pgw")
                os.replace(os.path.join(where, name + ".wld"), os.path.join(where, world))
                with open(os.path.join(where, name + ".prj"), "w", encoding="utf-8") as f:
                    f.write(esri_wkt(part["srs"]))
                files += [main, world, name + ".prj"]
                # GDAL's sidecar holds the CRS too: QGIS (GDAL) reads the CRS from it, not from the .prj
                if os.path.isfile(os.path.join(where, main + ".aux.xml")):
                    files.append(main + ".aux.xml")
            else:
                main = name + ".kmz"
                run(["gdal_translate", "-of", "KMLSUPEROVERLAY", "-co", "FORMAT=AUTO",
                     "-co", "NAME=%s" % part["title"], image, main], "Writing the KMZ", *at(88, 12), cwd=where)
                files.append(main)
        return [(os.path.join(where, f), f) for f in files]

    try:
        os.makedirs(folder, exist_ok=True)
        check()
        out = []
        share = 94.0 / len(parts)
        for i, part in enumerate(parts):
            check()
            current.update(source=part["source"], title=part["title"])
            out += one(part, os.path.join(folder, "part-%d" % (i + 1)), i * share, share)
        current["title"] = ""

        boundary = job.get("boundary") if several else parts[0]["boundary"]
        if boundary:
            check()
            with open(os.path.join(folder, "srs.wkt"), "w", encoding="utf-8") as f:
                f.write(job["srs"] if several else parts[0]["srs"])
            with open(os.path.join(folder, "boundary.geojson"), "w", encoding="utf-8") as f:
                json.dump({"type": "FeatureCollection", "features": [
                    {"type": "Feature", "properties": {"name": job["name"]}, "geometry": json.loads(boundary)}]}, f)
            run(["ogr2ogr", "-f", "DXF", "-t_srs", "srs.wkt", "boundary.dxf", "boundary.geojson"],
                "Writing the boundary", 95, 2, cwd=folder)
            out += [(os.path.join(folder, "boundary.dxf"), "boundary.dxf"),
                    (os.path.join(folder, "boundary.geojson"), "boundary.geojson")]
        if job.get("missed"):
            with open(os.path.join(folder, "not-exported.txt"), "w", encoding="utf-8") as f:
                f.write("Not exported:\n" + "".join("- %s\n" % m for m in job["missed"]))
            out.append((os.path.join(folder, "not-exported.txt"), "not-exported.txt"))

        check()
        if job["zip"]:
            result = os.path.join(folder, job["name"] + ".zip")
            with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as z:
                for path, arcname in out:
                    z.write(path, arcname)
        else:
            result = os.path.join(folder, out[0][1])
            os.replace(out[0][0], result)
        for entry in os.listdir(folder):
            path = os.path.join(folder, entry)
            if path != result:
                if os.path.isdir(path):
                    shutil.rmtree(path, ignore_errors=True)
                else:
                    os.remove(path)
        progress("Done", 100, last=True)
        return {"file": result}
    except Exception as e:
        log.warning("TweakUI export %s: %s", folder, e, exc_info=not isinstance(e, (Stop, ToolFailed)))
        message = str(e)
        if isinstance(e, Stop):
            pass
        elif (isinstance(e, OSError) and e.errno == errno.ENOSPC) or "No space left" in message:
            message = "The server ran out of disk space"
        elif not os.path.isfile(current["source"]):
            message = "The orthophoto is no longer available"
        else:
            message = "The export failed: %s" % message
        if several and current["title"] and not isinstance(e, Stop):
            message = "%s: %s" % (current["title"], message)
        shutil.rmtree(folder, ignore_errors=True)
        return {"error": message}
