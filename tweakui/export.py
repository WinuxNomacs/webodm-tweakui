"""
2D Map > Advanced Map Export: a task's orthophoto, Surface Model, Terrain Model or Plant Health (the layers), whole or
the area of a polygon, at a chosen resolution, CRS and format, made by a job on WebODM's worker (run_function_async)
and downloaded through WebODM's /api/workers/. The coloured formats of the elevation models and Plant Health are
painted by WebODM's own raster export (app.raster_utils.export_raster: its colour maps, hillshade and formulas), on the
pixels this module has cut and resampled.

describe(task) is what the Export dialog shows; plan(task, data) checks a request and works out the output (its CRS,
extent, resolution and size); start(task, plan) starts the job, or answers WebODM's own download when nothing would
change. make(job) is the job: self-contained (its imports inside), since run_function_async sends its source to the
worker.

The output's pixels line up with the orthophoto's when it stays in the task's CRS (so a downscaled export's pixels
cover whole pixels of the original), and with multiples of the resolution in another CRS (gdalwarp's -tap), so two
exports of one place overlay exactly. Downscaling averages pixels; full size keeps them (nearest).

A turned export (turn: the bearing of the image's up from the output CRS's grid north) is on a grid turned by it:
square pixels on multiples of the resolution in the turned frame, so two turned exports of one place at one angle
overlay too. Its georeferencing carries the turn (GeoTIFF's ModelTransformation tag, a world file's rotation terms);
ASCII Grid, XYZ and KMZ can't hold one and refuse it.
"""
import json
import logging
import math
import os
import re
import shutil
import uuid

from django.conf import settings as django_settings
from osgeo import gdal, ogr, osr

# Each format and its file's extension
FORMATS = {"gtiff-raw": "tif", "gtiff-cad": "tif", "jpg": "jpg", "png": "png", "kmz": "kmz", "asc": "asc", "xyz": "xyz"}
# The formats that take the orthophoto's red, green and blue (8-bit), or the colours painted from an elevation model
# or Plant Health, and lay them on a background
RGB_FORMATS = ("gtiff-cad", "jpg", "png", "kmz")
# The layers: WebODM's asset each is read from, its name in sentences, its formats. Plant Health is the orthophoto
# through a formula (WebODM's app/api/formulas.py), as WebODM's map shows it
LAYERS = {
    "orthophoto": {"asset": "orthophoto", "what": "orthophoto",
                   "formats": ["gtiff-raw", "gtiff-cad", "jpg", "png", "kmz"]},
    "dsm": {"asset": "dsm", "what": "Surface Model", "formats": ["gtiff-raw", "asc", "xyz", "gtiff-cad", "jpg", "png", "kmz"]},
    "dtm": {"asset": "dtm", "what": "Terrain Model", "formats": ["gtiff-raw", "asc", "xyz", "gtiff-cad", "jpg", "png", "kmz"]},
    "plant": {"asset": "orthophoto", "what": "Plant Health", "formats": ["gtiff-raw", "gtiff-cad", "jpg", "png", "kmz"]},
}
ELEVATION = ("dsm", "dtm")
# The colour maps WebODM's map offers (app/api/tiler.py's Metadata), those its export can paint with checked at use
COLOR_MAPS = {
    "elevation": [("viridis", "Viridis"), ("jet", "Jet"), ("terrain", "Terrain"), ("gist_earth", "Earth"),
                  ("pastel1", "Pastel")],
    "plant": [("rdylgn", "RdYlGn"), ("spectral", "Spectral"), ("rdylgn_r", "RdYlGn (Reverse)"),
              ("spectral_r", "Spectral (Reverse)"), ("rplumbo", "Rplumbo (Better NDVI)"), ("discrete_ndvi", "Contrast NDVI"),
              ("better_discrete_ndvi", "Custom NDVI Index"), ("viridis", "Viridis"), ("plasma", "Plasma"),
              ("inferno", "Inferno"), ("magma", "Magma"), ("cividis", "Cividis"), ("jet", "Jet"), ("jet_r", "Jet (Reverse)")],
}
# WebODM's hillshades (its Layers panel): None, Normal, Extruded
HILLSHADES = (0, 6, 18)
# A nodata value for elevations and indexes, as WebODM's export writes
NODATA = -9999
# About how many bytes a pixel takes in each raw format of an elevation model (ASCII Grid: "219.123 "; XYZ points:
# "410964.786 4661816.030 219.123\n")
ASC_BYTES, XYZ_BYTES = 9, 32
# XYZ points at most: about 3 GB of text, written in about 2.5 minutes (measured 2026-11-30 on the dev machine: a
# million-pixel DSM in 1.5 s, 31 bytes a point, zipped to a seventh)
XYZ_LIMIT = 100 * 1000 * 1000
BACKGROUNDS = ("white", "transparent")
# An area's points at most (a drawn polygon, a circle sent as one)
MAX_POINTS = 1000
# The longest side of a rectangle built square to the export's grid, in metres
MAX_RECT = 100000
# JPEG's width and height are 16-bit fields (WebODM refuses the same)
JPEG_LIMIT = 65000
# A GeoTIFF (CAD) is a classic TIFF (no BigTIFF, which CAD may not read): 4 GB at most, counted uncompressed
CAD_LIMIT = 4 * 1024 ** 3
# How much smaller than full size at most
MAX_SCALE = 1000
# The share of the disk an export must leave free: WebODM processes tasks on the same disk
DISK_RESERVE = 0.1
# A GDAL run's deadline: this, plus a second for each PIXELS_PER_SECOND of output (only to stop a hung tool)
DEADLINE_BASE = 600
PIXELS_PER_SECOND = 250000
# How long the Export dialog waits on a job beyond its deadline (the worker's queue) before it gives up on it (a
# restarted worker loses a job, and WebODM's check then never says it's ready)
QUEUE_ALLOWANCE = 300
# The formats a north arrow is drawn in: images (not GeoTIFF (Raw), the values, nor KMZ, draped on Google Earth)
ARROW_FORMATS = ("gtiff-cad", "jpg", "png")
# The preview's longer side, in pixels; how long it may take, in seconds; a layer larger than PREVIEW_PLAIN px a side
# whose overviews are more than PREVIEW_OVERVIEW times finer than the preview isn't previewed (it would be read whole)
PREVIEW_SIZE = 256
PREVIEW_DEADLINE = 10
PREVIEW_PLAIN = 4000
PREVIEW_OVERVIEW = 4
# The formats that can't be turned (an ASCII Grid's header is north up, XYZ points have no up, Google Earth shows a
# KMZ north up), as a sentence names them
UNTURNED = {"asc": "An ASCII Grid", "xyz": "XYZ points", "kmz": "A KMZ"}
UNITS_NAMES = {"m": "metres", "ftUS": "US survey feet", "ft": "feet", "deg": "degrees"}


class ExportError(ValueError):
    """A request the export can't do, with a sentence the dialog shows"""


class NoOrthophoto(ExportError):
    pass


class Outside(ExportError):
    """The area misses the orthophoto or the task's crop (in a several-task export, that task is left out)"""


def _srs(definition=None, epsg=None):
    srs = osr.SpatialReference()
    try:
        if epsg is not None and srs.ImportFromEPSG(epsg) != 0:
            return None
        if epsg is None and definition and srs.ImportFromWkt(definition) != 0:
            return None
    except (OverflowError, TypeError, RuntimeError):
        # A code too large for GDAL's int, or GDAL's exceptions turned on
        return None
    # Longitude first, as GeoJSON and Leaflet have it (GDAL 3 otherwise follows EPSG:4326's latitude first)
    srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return srs


def _wgs84():
    return _srs(epsg=4326)


def raster_path(task, layer="orthophoto"):
    from app.api.tiler import get_raster_path
    path = get_raster_path(task, LAYERS[layer]["asset"])
    if not path or not os.path.isfile(path):
        raise NoOrthophoto("This task has no %s" % LAYERS[layer]["what"])
    return path


def _open(task, layer="orthophoto"):
    path = raster_path(task, layer)
    what = LAYERS[layer]["what"]
    ds = gdal.Open(path)
    if ds is None:
        raise NoOrthophoto("The %s can't be read" % what)
    srs = _srs(ds.GetProjection())
    if srs is None or not ds.GetProjection():
        raise ExportError("The %s is not georeferenced" % what)
    return path, ds, srs


def thermal(task):
    """A thermal task (an orthophoto of one band and alpha): WebODM's map names its Plant Health "Thermal" and paints
    it with the Celsius formula"""
    return len(task.orthophoto_bands or []) == 2


def default_paint(task, layer):
    """A layer's colours as WebODM's map starts them (Map.jsx): an elevation model in Viridis with the Normal
    hillshade; Plant Health NDVI with a near-infrared band, else VARI, in RdYlGn; a thermal task in Celsius, Magma"""
    if layer in ELEVATION:
        return {"color_map": "viridis", "hillshade": 6}
    if layer == "plant":
        if thermal(task):
            return {"formula": "Celsius", "bands": "L", "color_map": "magma"}
        names = [(b.get("name") or "").lower() for b in task.orthophoto_bands or []]
        nir = all(n in names for n in ("red", "green", "nir"))
        return {"formula": "NDVI" if nir else "VARI", "bands": "auto", "color_map": "rdylgn"}
    return {}


def _expression(task, formula, bands, band_count):
    """Plant Health's band math for the orthophoto's bands: (expression, range), as WebODM's export does"""
    from app.api.formulas import get_auto_bands, lookup_formula
    try:
        if bands == "auto":
            bands, match = get_auto_bands(task.orthophoto_bands or [], formula)
            if not match:
                # WebODM would fall back to a band order that misreads the bands (blue as near-infrared)
                raise ExportError("Plant Health: this orthophoto hasn't the bands %s needs" % formula)
        expr, hrange = lookup_formula(formula, bands)
    except (ValueError, KeyError) as e:
        raise ExportError("Plant Health: %s" % e)
    used = [int(b) for b in re.findall(r"b(\d+)", expr)]
    if not used or max(used) > band_count:
        raise ExportError("Plant Health: the orthophoto hasn't the bands %s needs" % formula)
    return expr, hrange


def _color_map(name):
    """A colour map WebODM's export can paint with (its rio-tiler's), or ExportError"""
    from app.raster_utils import InvalidColorMapName, colormap
    try:
        colormap.get(name)
    except (InvalidColorMapName, KeyError, TypeError):
        raise ExportError("Unknown colour map: %s" % name)
    return name


def _paint(task, data, layer, band_count):
    """The colours of a painted layer: {color_map, hillshade, rescale, expression}; for Plant Health also its
    expression (raw too)"""
    defaults = default_paint(task, layer)
    paint = {"color_map": None, "hillshade": None, "rescale": None, "expression": None, "formula": None}
    hrange = None
    if layer == "plant":
        formula = data.get("formula") or defaults["formula"]
        bands = data.get("bands") or (defaults["bands"] if formula == defaults["formula"] else "auto")
        if not isinstance(formula, str) or not isinstance(bands, str):
            raise ExportError("Plant Health: the formula and its bands must be text")
        paint["expression"], hrange = _expression(task, formula, bands, band_count)
        paint["formula"] = formula
    paint["color_map"] = _color_map(data.get("color_map") or defaults["color_map"])
    if layer in ELEVATION:
        hillshade = _number(data, "hillshade", 0)
        paint["hillshade"] = defaults["hillshade"] if hillshade is None else hillshade
    rescale = data.get("rescale")
    if isinstance(rescale, str):
        rescale = rescale.split(",")
    if rescale not in (None, "", []):
        try:
            low, high = float(rescale[0]), float(rescale[1])
        except (TypeError, ValueError, IndexError, KeyError):
            raise ExportError("Rescale must be two numbers")
        if not (math.isfinite(low) and math.isfinite(high)) or low >= high:
            raise ExportError("Rescale must be two numbers, the first the smaller")
        paint["rescale"] = [low, high]
    elif hrange:
        # Without the map's range, the formula's own (as WebODM's export paints an index from -1 to 1)
        paint["rescale"] = [float(hrange[0]), float(hrange[1])]
    return paint


def formulas(task, band_count):
    """The Plant Health formulas WebODM offers for this orthophoto's bands, each found with its bands"""
    from app.api.formulas import get_algorithm_list
    found = []
    for algo in get_algorithm_list(max(band_count - 1, 1)):
        try:
            _expression(task, algo["id"], "auto", band_count)
        except ExportError:
            continue
        found.append({"id": algo["id"], "help": str(algo.get("help") or "")})
    return found


def color_maps(kind):
    """The colour maps a kind of layer offers (elevation, plant), those WebODM's export can paint with"""
    out = []
    for key, label in COLOR_MAPS[kind]:
        try:
            _color_map(key)
        except ExportError:
            continue
        out.append({"id": key, "label": label})
    return out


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
    """GET: the task's name, the orthophoto's size, resolution, CRS and bands, whether the RGB formats can take it,
    and its layers (each with its size, formats and colours as WebODM's map starts them)"""
    _path, ds, srs = _open(task)
    gt = ds.GetGeoTransform()
    bands = _bands(ds)
    layers = [{"id": "orthophoto", "name": "Orthophoto", "width": ds.RasterXSize, "height": ds.RasterYSize,
               "resolution": abs(gt[1]), "formats": LAYERS["orthophoto"]["formats"]}]
    for layer, name in (("dsm", "Surface Model"), ("dtm", "Terrain Model")):
        try:
            _p, dem, dem_srs = _open(task, layer)
        except ExportError:
            continue
        dgt = dem.GetGeoTransform()
        layers.append({"id": layer, "name": name, "width": dem.RasterXSize, "height": dem.RasterYSize,
                       "resolution": abs(dgt[1]), "units": units(dem_srs), "formats": LAYERS[layer]["formats"],
                       "color_maps": color_maps("elevation"), "defaults": default_paint(task, layer)})
    found = formulas(task, ds.RasterCount)
    if found:
        layers.append({"id": "plant", "name": "Thermal" if thermal(task) else "Plant Health", "width": ds.RasterXSize,
                       "height": ds.RasterYSize, "resolution": abs(gt[1]), "formats": LAYERS["plant"]["formats"],
                       "formulas": found, "color_maps": color_maps("plant"), "defaults": default_paint(task, "plant")})
    return {"name": task.name or "", "width": ds.RasterXSize, "height": ds.RasterYSize, "resolution": abs(gt[1]),
            "resolution_y": abs(gt[5]), "crs": _crs(srs),
            "bands": bands, "rgb": _rgb_bands(bands) is not None, "crop": task.crop is not None,
            "formats": LAYERS["orthophoto"]["formats"], "rgb_formats": list(RGB_FORMATS), "layers": layers}


def _crop_json(crop):
    """The task's crop as GeoJSON: a GEOS polygon in WebODM 3.3.2, a GeoJSON geometry in 4.0.0. From the GEOS
    polygon's WKT, longitude first: its .json goes through GDAL 3, which writes EPSG:4326 latitude first"""
    if crop is None:
        return None
    if hasattr(crop, "wkt"):
        geom = ogr.CreateGeometryFromWkt(crop.wkt)
        return geom.ExportToJson() if geom is not None else None
    return json.dumps(crop)


def _crop(value):
    """The task's crop as WebODM stored it, as an OGR geometry: a Polygon or a MultiPolygon (3.3.2 stores the crop cut
    by the extent), repaired when that cut left a ring touching itself (4.1.0's clip); None when it can't be read"""
    geom = ogr.CreateGeometryFromJson(value) if value else None
    if geom is None or geom.IsEmpty():
        return None
    if not geom.IsValid():
        geom = geom.Buffer(0)
    if (geom is None or geom.IsEmpty() or geom.GetArea() <= 0
            or ogr.GT_Flatten(geom.GetGeometryType()) not in (ogr.wkbPolygon, ogr.wkbMultiPolygon)):
        return None
    geom.AssignSpatialReference(_wgs84())
    return geom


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


def _rect(value, srs):
    """A rectangle drawn on the 2D map ({corner: [longitude, latitude], width, height, angle}: width and height the
    lengths along its sides from that corner, in metres, east and north before it is turned; angle its turn on the
    map, degrees counterclockwise) in a projected CRS, square in its grid and exactly the lengths typed (as grid
    lengths). {corners: [(x, y)] from the first, turn: the bearing of the side on top when drawn from grid north,
    clockwise, as a request's turn}. A rectangle square to the map (0 or a quarter turn) is square to the grid; a
    turned one follows the map: its first side's grid direction is that side's end carried into the CRS, so its turn
    takes in the grid's convergence there"""
    if not isinstance(value, dict):
        raise ExportError("The rectangle must be an object")
    corner, width, height = value.get("corner"), value.get("width"), value.get("height")
    angle = value.get("angle")

    def number(v):
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)

    if not (isinstance(corner, list) and len(corner) == 2 and all(number(c) for c in corner)
            and -180 <= corner[0] <= 180 and -90 <= corner[1] <= 90):
        raise ExportError("The rectangle's corner must be a longitude and latitude")
    if not (number(width) and number(height) and 0 < abs(width) <= MAX_RECT and 0 < abs(height) <= MAX_RECT):
        raise ExportError("The rectangle's width and height must be more than 0 and at most %d m" % MAX_RECT)
    if angle is None:
        angle = 0
    if not number(angle):
        raise ExportError("The rectangle's angle must be a number of degrees")
    angle = float(angle) % 360
    point = ogr.Geometry(ogr.wkbPoint)
    point.AddPoint_2D(float(corner[0]), float(corner[1]))
    point.AssignSpatialReference(_wgs84())
    if point.TransformTo(srs) != 0:
        raise ExportError("The rectangle can't be carried into the export's CRS")
    x, y = point.GetX(), point.GetY()
    quarter = round(angle / 90)
    if abs(angle - quarter * 90) < 1e-9:
        # Square to the map: square to the grid, its sides along the grid's axes exactly
        right = ((1, 0), (0, 1), (-1, 0), (0, -1))[quarter % 4]
    else:
        # The first side's end on the ground (an azimuthal equidistant CRS at the corner: lengths and directions from
        # it are true), carried into the CRS
        local = osr.SpatialReference()
        local.ImportFromProj4("+proj=aeqd +lat_0=%.12f +lon_0=%.12f +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs"
                              % (corner[1], corner[0]))
        local.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        a = math.radians(angle)
        end = ogr.Geometry(ogr.wkbPoint)
        end.AddPoint_2D(width * math.cos(a), width * math.sin(a))
        end.AssignSpatialReference(local)
        if end.TransformTo(srs) != 0:
            raise ExportError("The rectangle can't be carried into the export's CRS")
        dx, dy = end.GetX() - x, end.GetY() - y
        length = math.hypot(dx, dy)
        if not length:
            raise ExportError("The rectangle can't be carried into the export's CRS")
        sign = 1 if width > 0 else -1
        right = (dx / length * sign, dy / length * sign)
    up = (-right[1], right[0])
    per = _meters_per_unit(srs)
    w, h = width / per, height / per
    corners = [(x, y), (x + right[0] * w, y + right[1] * w),
               (x + right[0] * w + up[0] * h, y + right[1] * w + up[1] * h), (x + up[0] * h, y + up[1] * h)]
    turn = math.degrees(math.atan2(up[0], up[1]))
    if turn <= -180:
        turn += 360
    return {"corners": corners, "turn": turn + 0.0}


def _quarters_apart(a, b):
    """Whether two turns are a whole number of quarter turns apart (within a hundredth of a degree: under a pixel
    over 5,000)"""
    d = (a - b) % 90
    return min(d, 90 - d) < 0.01


def _box_area(box, srs):
    """A box in a CRS as the area polygon in EPSG:4326 (its sides densified, so it stays the box when carried back)"""
    xmin, ymin, xmax, ymax = box
    return _ring_area([(xmin, ymin), (xmax, ymin), (xmax, ymax), (xmin, ymax)], srs)


def _ring_area(corners, srs):
    """A polygon's corners in a CRS as the area polygon in EPSG:4326 (densified, as _box_area)"""
    ring = ogr.Geometry(ogr.wkbLinearRing)
    for x, y in list(corners) + [corners[0]]:
        ring.AddPoint_2D(x, y)
    poly = ogr.Geometry(ogr.wkbPolygon)
    poly.AddGeometry(ring)
    poly.AssignSpatialReference(srs)
    xs, ys = [c[0] for c in corners], [c[1] for c in corners]
    poly.Segmentize(max(max(xs) - min(xs), max(ys) - min(ys)) / 20)
    if poly.TransformTo(_wgs84()) != 0:
        raise ExportError("The rectangle can't be carried into longitude and latitude")
    return poly


def _turn(value):
    """A request's turn: the bearing of the image's up from the output CRS's grid north, in degrees clockwise, -180
    to 180; 0 for none"""
    if value is None or value == "":
        return 0.0
    sentence = "Turn must be a number of degrees from -180 to 180"
    if isinstance(value, bool):
        raise ExportError(sentence)
    try:
        turn = float(value)
    except (TypeError, ValueError):
        raise ExportError(sentence)
    if not math.isfinite(turn) or not -180 <= turn <= 180:
        raise ExportError(sentence)
    return turn + 0.0


def _points(geom):
    """Every vertex of a polygon or multipolygon: [(x, y)]"""
    found = []

    def walk(value):
        if value and isinstance(value[0], (int, float)):
            found.append((value[0], value[1]))
        else:
            for v in value:
                walk(v)

    walk(json.loads(geom.ExportToJson())["coordinates"])
    return found


def _turned_grid(geom, turn, res, corners=None):
    """A turned export's pixel grid over geom (in the output CRS): square pixels of res, columns along the turned
    right and rows down it, the box widened to whole pixels on multiples of res in the turned frame; or, given a
    rectangle's corners square to that frame (or nearly: a turn typed to a few decimals), from its top left corner,
    its sides whole pixels (a little longer at a resolution that doesn't divide them). {gt: GDAL's geotransform,
    width, height}"""
    t = math.radians(turn)
    right, up = (math.cos(t), -math.sin(t)), (math.sin(t), math.cos(t))
    pts = corners if corners is not None else _points(geom)
    us = [x * right[0] + y * right[1] for x, y in pts]
    vs = [x * up[0] + y * up[1] for x, y in pts]
    # A hair's tolerance, so an edge already on the grid isn't pushed a pixel out by rounding
    e = res * 1e-6
    if corners is not None:
        # The top left corner, and the sides' own lengths across and down (not their slightly turned spans)
        top_left = min(range(4), key=lambda i: us[i] - vs[i])
        umin, vmax = us[top_left], vs[top_left]
        sides = [(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]), (pts[3][0] - pts[0][0], pts[3][1] - pts[0][1])]
        across = max(sides, key=lambda d: abs(d[0] * right[0] + d[1] * right[1]))
        down = sides[1] if across is sides[0] else sides[0]
        umax = umin + max(1, math.ceil((math.hypot(*across) - e) / res)) * res
        vmin = vmax - max(1, math.ceil((math.hypot(*down) - e) / res)) * res
    else:
        umin, umax = math.floor((min(us) + e) / res) * res, math.ceil((max(us) - e) / res) * res
        vmin, vmax = math.floor((min(vs) + e) / res) * res, math.ceil((max(vs) - e) / res) * res
    width, height = max(1, round((umax - umin) / res)), max(1, round((vmax - vmin) / res))
    x0, y0 = umin * right[0] + vmax * up[0], umin * right[1] + vmax * up[1]
    return {"gt": [x0, res * right[0], -res * up[0], y0, res * right[1], -res * up[1]], "width": width, "height": height}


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


def _no_values(ds, geom):
    """Whether an elevation model has no value at all within a geometry's envelope (in its CRS), read from its
    overviews (a small read)"""
    gt = ds.GetGeoTransform()
    xmin, xmax, ymin, ymax = geom.GetEnvelope()
    x0 = max(int((xmin - gt[0]) / gt[1]), 0)
    x1 = min(math.ceil((xmax - gt[0]) / gt[1]), ds.RasterXSize)
    y0 = max(int((ymax - gt[3]) / gt[5]), 0)
    y1 = min(math.ceil((ymin - gt[3]) / gt[5]), ds.RasterYSize)
    if x1 <= x0 or y1 <= y0:
        return True
    band = ds.GetRasterBand(1)
    data = band.ReadAsArray(x0, y0, x1 - x0, y1 - y0, buf_xsize=min(x1 - x0, 256), buf_ysize=min(y1 - y0, 256))
    if data is None:
        return False
    nodata = band.GetNoDataValue()
    import numpy as np
    valid = ~np.isnan(data)
    if nodata is not None:
        valid &= data != nodata
    return not valid.any()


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


def _bytes_per_pixel(ds, fmt, background, layer="orthophoto"):
    if fmt in RGB_FORMATS:
        return 4 if background == "transparent" and fmt != "jpg" else 3
    if fmt == "asc":
        return ASC_BYTES
    if fmt == "xyz":
        return XYZ_BYTES
    if layer != "orthophoto":
        # Float32 elevations or index values
        return 4
    return sum(gdal.GetDataTypeSize(ds.GetRasterBand(i).DataType) // 8 for i in range(1, ds.RasterCount + 1))


def _meters_per_unit(srs):
    """How many metres one of a CRS's linear units is (1 for a geographic CRS: its heights are in metres)"""
    if srs.IsGeographic():
        return 1.0
    return srs.GetLinearUnits() or 1.0


def z_units(srs):
    """The unit an elevation model's values are given in for an output CRS: the CRS's linear unit, metres for a
    geographic CRS"""
    return "m" if srs.IsGeographic() else units(srs)


def tmp_folder():
    return django_settings.MEDIA_TMP


def plan(task, data, grid=None):
    """Checks a request (layer, area, scale or resolution, epsg, format, background, and a painted layer's colours)
    and works out the output: a dict of what the dialog shows (width, height, resolution, units, crs,
    estimated_bytes, filename), whether nothing would change (unchanged), the output's pixel grid (grid: srs, res,
    res_y, origin), and the job for make(). With a grid (another task's, in a several-task export), the output is on
    that grid: its CRS, resolution and origin. With clamp (several layers), a resolution finer than the layer's own
    is its own"""
    if not isinstance(data, dict):
        raise ExportError("Expected an object")
    layer = data.get("layer") or "orthophoto"
    if not isinstance(layer, str) or layer not in LAYERS:
        raise ExportError("Unknown layer: %s" % layer)
    what = LAYERS[layer]["what"]
    path, ds, src_srs = _open(task, layer)

    fmt = data.get("format") or "gtiff-raw"
    if not isinstance(fmt, str) or fmt not in FORMATS:
        raise ExportError("Unknown format: %s" % fmt)
    if fmt not in LAYERS[layer]["formats"]:
        raise ExportError("The %s can't be exported as %s" % (what, fmt))
    background = data.get("background") or "white"
    if background not in BACKGROUNDS:
        raise ExportError("Background must be white or transparent")
    if fmt == "jpg":
        background = "white"
    north_arrow = data.get("north_arrow")
    if north_arrow is None:
        north_arrow = False
    if not isinstance(north_arrow, bool):
        raise ExportError("North Arrow must be true or false")

    bands = _bands(ds)
    rgb = _rgb_bands(bands)
    if layer == "orthophoto" and fmt in RGB_FORMATS and rgb is None:
        raise ExportError("This orthophoto has no 8-bit red, green and blue bands: export it as GeoTIFF (Raw)")
    painted = layer != "orthophoto" and fmt in RGB_FORMATS
    paint = _paint(task, data, layer, ds.RasterCount) if painted or layer == "plant" else None

    epsg = data.get("epsg")
    if grid is not None:
        dst_srs = _srs(grid["srs"])
        epsg = _epsg_of(dst_srs)
    elif epsg in (None, ""):
        dst_srs = src_srs
        epsg = None
    else:
        if isinstance(epsg, bool) or not (isinstance(epsg, int) or (isinstance(epsg, str) and epsg.strip().isdigit())):
            raise ExportError("EPSG must be a whole number")
        epsg = int(epsg)
        dst_srs = _srs(epsg=epsg) if epsg > 0 else None
        if dst_srs is None:
            raise ExportError("Unknown EPSG code: %s" % epsg)
        # A geocentric or a vertical CRS would make a file of nothing a map can show
        if dst_srs.IsGeocentric() or not (dst_srs.IsProjected() or dst_srs.IsGeographic()):
            raise ExportError("EPSG:%d isn't a map projection or latitude and longitude" % epsg)
    same_crs = bool(dst_srs.IsSame(src_srs))
    # The area, and a rectangle drawn on the map (not in a CRS in degrees, where it is the area as drawn)
    area = data.get("area")
    area_geom = _polygon(area, "area") if area not in (None, "", {}) else None
    rect = None
    if area_geom is not None and data.get("rect") not in (None, "", {}) and not dst_srs.IsGeographic():
        rect = _rect(data["rect"], dst_srs)
    # The turn: another task's grid's, the request's, or with none asked a rectangle's own where it can be turned
    asked = data.get("turn")
    if grid is not None:
        turn = grid.get("turn") or 0.0
    elif asked in (None, "") and rect is not None and fmt not in UNTURNED:
        turn = rect["turn"]
    else:
        turn = _turn(asked)
    if turn:
        if fmt in UNTURNED:
            raise ExportError("%s can't be turned: export it north up or as GeoTIFF" % UNTURNED[fmt])
        if dst_srs.IsGeographic():
            raise ExportError("A map in latitude and longitude can't be turned: choose a CRS in metres or feet")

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
        if not data.get("clamp"):
            raise ExportError("That is finer than the %s's own %g %s: full size is the most"
                              % (what, native, UNITS_NAMES.get(units(dst_srs), units(dst_srs))))
        res = native
    if grid is None and res > native * MAX_SCALE * 1.001:
        raise ExportError("That is more than %d times smaller than full size" % MAX_SCALE)
    if grid is None:
        full_size = res <= native * 1.001
        # Full size keeps the orthophoto's pixels, square or not; smaller is square
        res_y = native_y if full_size else res
        if full_size:
            res = native
        if (fmt == "asc" or turn) and res_y != res:
            # An ASCII Grid's cells are square, and a turned grid's
            res = res_y = max(res, res_y)

    # The cut: the area and the task's crop, where both are. A rectangle is exactly its size when the image is turned
    # with it or by quarter turns from it: north up, its box on the output's grid (rect_box); turned, the turned grid
    # anchored on it. Otherwise it is the area, cut from the box (turned or not) around it
    rect_box = None
    exact = rect is not None and _quarters_apart(turn, rect["turn"])
    if rect is not None:
        area_geom = _ring_area(rect["corners"], dst_srs)
        if exact and not turn:
            xs, ys = [c[0] for c in rect["corners"]], [c[1] for c in rect["corners"]]
            rect_box = (min(xs), min(ys), max(xs), max(ys))
    crop_json = _crop_json(task.crop)
    crop_geom = None
    if crop_json:
        # A crop that can't be read refuses the export rather than export more than the task shows
        crop_geom = _crop(crop_json)
        if crop_geom is None:
            raise ExportError("The task's crop can't be read")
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
            raise Outside("The area is outside the %s" % what)
        inside.AssignSpatialReference(src_srs)
        if layer in ELEVATION and _no_values(ds, inside):
            raise Outside("The area has no elevations in the %s" % what)
        if not same_crs:
            # Densified in the orthophoto's own units (it is still in its CRS), every ten of its pixels
            inside.Segmentize(max(abs(gt[1]) * 10, 1e-9))
            if inside.TransformTo(dst_srs) != 0:
                raise ExportError("The area can't be carried into EPSG:%s" % epsg)
        xmin, xmax, ymin, ymax = inside.GetEnvelope()
        extent = (max(xmin, whole[0]), max(ymin, whole[1]), min(xmax, whole[2]), min(ymax, whole[3]))
    if rect_box is not None:
        # The rectangle whole, past the orthophoto's edge too (the Background there), so the file is its size
        extent = rect_box

    turned = None
    if turn:
        # What the turned grid covers: the cut, else the whole layer, in the output CRS
        shape = inside if cut is not None else _footprint(ds)
        if cut is None:
            shape.AssignSpatialReference(src_srs)
            if not same_crs:
                shape.Segmentize(max(abs(gt[1]) * 10, 1e-9))
                if shape.TransformTo(dst_srs) != 0:
                    raise ExportError("The %s can't be carried into EPSG:%s" % (what, epsg))
        turned = _turned_grid(shape, turn, res, rect["corners"] if exact else None)
        if full_size:
            # The resampling's scale, which gdalwarp would take from the boxes (a turned pixel's is wider) and blur.
            # Only at full size: a smaller export reads an overview, which the scale (of the full-size pixel) would
            # misjudge, and averaging takes no scale
            turned["scale"] = [native / res, native_y / res]
    if grid is not None:
        origin = tuple(grid["origin"]) if grid["origin"] else None
    elif rect_box is not None:
        # Pixels from the rectangle's corner, so its sides are whole pixels when the resolution divides them
        origin = (rect_box[0], rect_box[3])
    else:
        origin = (gt[0], gt[3]) if same_crs else None
    te = _snap(extent, res, res_y, origin)
    width = round((te[2] - te[0]) / res)
    height = round((te[3] - te[1]) / res_y)
    if turned:
        te = None
        width, height = turned["width"], turned["height"]
    unit = units(dst_srs)
    estimated = width * height * _bytes_per_pixel(ds, fmt, background, layer)

    if fmt == "jpg" and max(width, height) > JPEG_LIMIT:
        raise ExportError("%d x %d px is too large for JPEG (%d px a side at most): choose a lower resolution or "
                          "another format" % (width, height, JPEG_LIMIT))
    if fmt == "xyz" and width * height > XYZ_LIMIT:
        raise ExportError("%d x %d px is too many points for XYZ (%d million at most): choose a lower resolution or "
                          "ASCII Grid" % (width, height, XYZ_LIMIT // 1000000))
    if fmt == "gtiff-cad" and estimated > CAD_LIMIT:
        raise ExportError("That is over 4 GB, too large for a GeoTIFF (CAD): choose a lower resolution or GeoTIFF "
                          "(Raw)")
    folder = tmp_folder()
    os.makedirs(folder, exist_ok=True)
    # The RGB formats write the image twice on the way (warped, then laid on the background), a painted layer three
    # times (its values, the colours, laid on the background); Plant Health's raw index is made from the warped bands
    if painted:
        needed = estimated * 3
    elif layer == "plant":
        needed = estimated + width * height * _bytes_per_pixel(ds, "gtiff-raw", background)
    elif fmt in ("asc", "xyz"):
        needed = estimated + width * height * 4
    else:
        needed = estimated * (2 if fmt in RGB_FORMATS else 1)
    _check_disk(folder, needed)

    # An elevation model's values in the output CRS's unit (feet in a State Plane zone in feet)
    z_factor, z_unit = 1.0, None
    if layer in ELEVATION:
        z_factor = _meters_per_unit(src_srs) / _meters_per_unit(dst_srs)
        if abs(z_factor - 1) < 1e-9:
            z_factor = 1.0
        z_unit = z_units(dst_srs)
        if paint is not None and paint["rescale"] and z_factor != 1:
            paint["rescale"] = [v * z_factor for v in paint["rescale"]]

    from app.api.common import get_asset_download_filename
    asset = layer
    if layer == "plant":
        asset = "plant-" + (_slug(paint["formula"]) or "index")
    # WebODM's name starts with "-" for a task named "- Field 3" or "Поле 1", which GDAL would take for an option
    name = get_asset_download_filename(task, asset).lstrip("-") or asset
    if area_geom is not None:
        name += "-area"
    label = resolution_label(res, unit)
    if label and not full_size:
        name += "-" + label
    if turn:
        name += "-turned%g" % turn
    zipped = area_geom is not None or fmt in ("jpg", "png", "asc", "xyz")
    filename = name + "." + ("zip" if zipped else FORMATS[fmt])

    unchanged = (grid is None and area_geom is None and crop_geom is None and fmt == "gtiff-raw" and full_size
                 and same_crs and layer != "plant" and z_factor == 1.0 and not turn)
    deadline = DEADLINE_BASE + width * height // PIXELS_PER_SECOND
    limit = getattr(django_settings, "WORKERS_MAX_TIME_LIMIT", None)
    if limit:
        deadline = min(deadline, max(int(limit) - 30, 30))

    float_type = any(b["type"].startswith("Float") for b in bands)
    job = {
        "source": path, "folder": os.path.join(folder, "tweakui-export-%s" % uuid.uuid4().hex), "name": name,
        "title": task.name or "Orthophoto", "format": fmt, "background": background, "srs": dst_srs.ExportToWkt(),
        "te": list(te) if te else None, "tr": [res, res_y], "turned": turned,
        # A turned grid resamples even at full size: bilinear there, averaged smaller
        "resampling": ("bilinear" if turn else "near") if full_size else "average",
        "cutline": cut.ExportToJson() if cut is not None else None,
        "boundary": area_geom.Intersection(crop_geom).ExportToJson() if area_geom is not None and crop_geom is not None
        else (area_geom.ExportToJson() if area_geom is not None else None),
        "rgb_bands": rgb if layer == "orthophoto" and fmt in RGB_FORMATS else None,
        "predictor": 3 if float_type or layer != "orthophoto" else 2,
        "zip": zipped, "deadline": deadline, "task": str(task.id), "layer": layer, "what": what, "paint": paint,
        "z_factor": z_factor, "z_unit": z_unit, "nodata": NODATA,
        "turn": turn, "north_arrow": north_arrow and fmt in ARROW_FORMATS,
        # What preview() needs whatever the format: the orthophoto's red, green and blue, a layer's colours, the
        # full-size pixel
        "preview_of": {"rgb_bands": rgb if layer == "orthophoto" else None,
                    "paint": paint if paint is not None or layer == "orthophoto"
                    else _paint(task, data, layer, ds.RasterCount),
                    "native": [native, native_y]},
    }
    crs = _crs(dst_srs)
    out_grid = {"srs": dst_srs.ExportToWkt(), "res": res, "res_y": res_y, "origin": list(origin) if origin else None,
                "turn": turn}
    return {"width": width, "height": height, "resolution": res, "resolution_y": res_y, "units": unit, "crs": crs,
            "full_size": full_size, "estimated_bytes": estimated, "filename": filename, "format": fmt,
            "unchanged": unchanged, "needed": needed, "grid": out_grid, "area": area_geom is not None,
            "label": label if not full_size else "", "layer": layer, "z_units": z_unit, "job": job,
            "ground": [width * res, height * res_y], "turn": turn, "rect_turn": rect["turn"] if rect else None,
            "area_json": area_geom.ExportToJson() if area_geom is not None else None}


# A path in a message: only its file's name is kept, a folder with spaces in its name too (C:\Users\A Name\...);
# make() has its own copy: it is sent to the worker alone
PATH = re.compile(r"(?:[A-Za-z]:)?[\\/](?:[^\s\\/:'\"]+(?: [^\s\\/:'\"]+)*[\\/])+([^\s\\/:'\"]+)")


def without_paths(text):
    """A message without the server's folders"""
    return PATH.sub(r"\1", text)


def _check_disk(folder, needed):
    """Refuses an export the disk hasn't room for, or one that would leave less than DISK_RESERVE of it free"""
    usage = shutil.disk_usage(folder)
    if needed > usage.free:
        raise ExportError("The server hasn't the disk space for this export (about %s needed): choose a lower "
                          "resolution or a smaller area" % _size(needed))
    if needed > usage.free - usage.total * DISK_RESERVE:
        raise ExportError("This export would leave less than %d%% of the server's disk free (about %s needed): choose a "
                          "lower resolution or a smaller area" % (round(DISK_RESERVE * 100), _size(needed)))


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


# The most layers one export takes (each of LAYERS once)
MAX_LAYERS = len(LAYERS)
# The inputs a layer of a several-layer request has of its own; the rest (area, size, CRS, background) are shared
LAYER_KEYS = ("layer", "format", "color_map", "hillshade", "rescale", "formula", "bands")


def _layers(data):
    """A request's layers: its "layers" list ([{layer, format, colours...}]), else the one layer its own fields give"""
    layers = data.get("layers")
    if layers in (None, []):
        return [{k: data.get(k) for k in LAYER_KEYS}]
    if not isinstance(layers, list) or not all(isinstance(entry, dict) for entry in layers):
        raise ExportError("layers must be a list of objects")
    if len(layers) > MAX_LAYERS:
        raise ExportError("At most %d layers in one export" % MAX_LAYERS)
    names = [entry.get("layer") or "orthophoto" for entry in layers]
    if not all(isinstance(n, str) and n in LAYERS for n in names):
        raise ExportError("Unknown layer: %s" % next(n for n in names if not isinstance(n, str) or n not in LAYERS))
    if len(set(names)) != len(names):
        raise ExportError("Each layer once")
    return [{k: entry.get(k) for k in LAYER_KEYS} for entry in layers]


def plan_many(project, tasks, data):
    """Several tasks of a project, several layers, or both, in one export, one zip. Within a layer, the first task
    that the area doesn't miss sets the CRS and pixel grid (its own CRS or the chosen EPSG, its full-size resolution
    times the scale, or the resolution given, its grid's origin) and every other task is on that grid, so a layer's
    files overlay pixel for pixel; each layer has its own resolution (with several layers, a resolution finer than a
    layer's own is its own). A task the area misses, or without the layer, is left out and listed (missed). A refusal
    names its task"""
    if not isinstance(data, dict):
        raise ExportError("Expected an object")
    if not tasks:
        raise ExportError("Choose at least one task")
    if len(tasks) > MAX_TASKS:
        raise ExportError("At most %d tasks in one export" % MAX_TASKS)
    layers = _layers(data)
    shared = {k: v for k, v in data.items() if k not in LAYER_KEYS and k != "layers"}
    if len(layers) > 1:
        shared["clamp"] = True
    parts, missed = [], []
    for entry in layers:
        grid = None
        what = LAYERS.get(entry.get("layer") or "orthophoto", {}).get("what", "layer")
        for task in tasks:
            name = task.name or str(task.id)
            try:
                p = plan(task, dict(shared, **entry), grid=grid)
            except Outside as e:
                missed.append({"task": name, "layer": entry.get("layer") or "orthophoto", "reason": str(e)})
                continue
            except NoOrthophoto as e:
                if len(layers) == 1 and len(tasks) == 1:
                    raise
                missed.append({"task": name, "layer": entry.get("layer") or "orthophoto", "reason": str(e)})
                continue
            except ExportError as e:
                prefix = name if len(layers) == 1 else "%s, %s" % (name, what)
                raise ExportError("%s: %s" % (prefix, e))
            if grid is None:
                grid = p["grid"]
            parts.append(p)
    if not parts:
        if all(m["reason"].startswith("This task has no") for m in missed):
            raise NoOrthophoto("None of these tasks has %s" % " or ".join(
                "a " + LAYERS[e.get("layer") or "orthophoto"]["what"] if e.get("layer") not in (None, "orthophoto")
                else "an orthophoto" for e in layers))
        raise Outside("The area is outside every task's %s" % (
            "orthophoto" if len(layers) == 1 and layers[0].get("layer") in (None, "orthophoto") else "layers"))
    first = parts[0]
    _check_disk(tmp_folder(), sum(p["needed"] for p in parts))
    # Each file named after its task and layer (twice the same name: numbered)
    seen = {}
    for p in parts:
        base = p["job"]["name"]
        seen[base] = seen.get(base, 0) + 1
        if seen[base] > 1:
            p["job"]["name"] = "%s-%d" % (base, seen[base])
            p["filename"] = p["job"]["name"] + p["filename"][len(base):]
    only_orthophoto = all((e.get("layer") or "orthophoto") == "orthophoto" for e in layers)
    if len(tasks) > 1:
        prefix = _slug(project.name) or "project"
    else:
        from app.api.common import get_asset_download_filename
        prefix = get_asset_download_filename(tasks[0], "").strip("-") or "task"
    name = prefix + ("-orthophoto" if only_orthophoto else "-export") + ("-area" if first["area"] else "")
    if first["label"]:
        name += "-" + first["label"]
    folder = os.path.join(tmp_folder(), "tweakui-export-%s" % uuid.uuid4().hex)
    deadline = sum(p["job"]["deadline"] for p in parts)
    limit = getattr(django_settings, "WORKERS_MAX_TIME_LIMIT", None)
    if limit:
        deadline = min(deadline, max(int(limit) - 30, 30))
    # The boundary is the drawn area, or the rectangle built on the grid (each task's file is cut to its own crop too)
    boundary = first["area_json"] if first["area"] else None
    job = {"folder": folder, "name": name, "zip": True, "deadline": deadline, "boundary": boundary, "srs": first["job"]["srs"],
           "missed": ["%s: %s" % (m["task"], m["reason"]) for m in missed],
           "parts": [dict(p["job"], folder=None, zip=False, boundary=None) for p in parts]}
    return {"parts": [dict(summary(p), task=p["job"]["task"]) for p in parts], "missed": missed,
            "filename": name + ".zip", "estimated_bytes": sum(p["estimated_bytes"] for p in parts),
            "resolution": first["resolution"], "resolution_y": first["resolution_y"], "units": first["units"],
            "crs": first["crs"], "format": first["format"], "turn": first["turn"], "rect_turn": first["rect_turn"],
            "job": job}


def summary_many(p):
    """What the dialog shows of a several-task plan (dry_run)"""
    return {k: p[k] for k in ("parts", "missed", "filename", "estimated_bytes", "resolution", "resolution_y", "units",
                              "crs", "format", "turn", "rect_turn")}


def start_many(p):
    """Starts a several-task job: {celery_task_id, filename, deadline}"""
    from app.plugins.worker import run_function_async
    result = run_function_async(make, p["job"], with_progress=True, with_cancel=True)
    return {"celery_task_id": result.task_id, "filename": p["filename"], "deadline": p["job"]["deadline"] + QUEUE_ALLOWANCE}


def summary(p):
    """What the dialog shows of a plan (dry_run)"""
    return {k: p[k] for k in ("width", "height", "resolution", "resolution_y", "units", "crs", "full_size", "estimated_bytes",
                              "filename", "format", "unchanged", "layer", "z_units", "ground", "turn", "rect_turn")}


def start(task, p):
    """Starts the job: {celery_task_id, filename, deadline} (deadline: how many seconds the dialog waits on it);
    or, when nothing would change, {url, filename} to WebODM's own download of the orthophoto, as WebODM's export
    does"""
    if p["unchanged"]:
        return {"url": "/api/projects/%s/tasks/%s/download/%s.tif" % (task.project_id, task.id,
                                                                     LAYERS[p["layer"]]["asset"]),
                "filename": p["filename"]}
    from app.plugins.worker import run_function_async
    result = run_function_async(make, p["job"], with_progress=True, with_cancel=True)
    return {"celery_task_id": result.task_id, "filename": p["filename"],
            "deadline": p["job"]["deadline"] + QUEUE_ALLOWANCE}


def _grid_of(part):
    """A job part's pixel grid: (GDAL geotransform, width, height), turned or north up"""
    if part.get("turned"):
        t = part["turned"]
        return t["gt"], t["width"], t["height"]
    te, (res, res_y) = part["te"], part["tr"]
    return [te[0], res, 0.0, te[3], 0.0, -res_y], round((te[2] - te[0]) / res), round((te[3] - te[1]) / res_y)


def _preview_grid(parts):
    """One grid over every part's (they share a CRS and a turn), PREVIEW_SIZE px on its longer side:
    {gt, width, height, res}"""
    gt0 = _grid_of(parts[0])[0]
    r = (gt0[1], gt0[4])
    d = (gt0[2], gt0[5])
    rn, dn = math.hypot(*r), math.hypot(*d)
    r, d = (r[0] / rn, r[1] / rn), (d[0] / dn, d[1] / dn)
    us, vs = [], []
    for part in parts:
        gt, width, height = _grid_of(part)
        u, v = gt[0] * r[0] + gt[3] * r[1], gt[0] * d[0] + gt[3] * d[1]
        us += [u, u + width * math.hypot(gt[1], gt[4])]
        vs += [v, v + height * math.hypot(gt[2], gt[5])]
    span_u, span_v = max(us) - min(us), max(vs) - min(vs)
    res = max(span_u, span_v) / PREVIEW_SIZE
    x0, y0 = min(us) * r[0] + min(vs) * d[0], min(us) * r[1] + min(vs) * d[1]
    return {"gt": [x0, res * r[0], res * d[0], y0, res * r[1], res * d[1]], "res": res,
            "width": max(1, math.ceil(span_u / res - 1e-6)), "height": max(1, math.ceil(span_v / res - 1e-6))}


def _too_large(path, res, native):
    """Whether a layer would be read whole for a preview at res: large, with no overview near the preview's size"""
    ds = gdal.Open(path)
    if ds is None:
        return True
    longest = max(ds.RasterXSize, ds.RasterYSize)
    factor = res / native
    if longest <= PREVIEW_PLAIN or factor <= PREVIEW_OVERVIEW:
        return False
    band = ds.GetRasterBand(1)
    coarsest = max([ds.RasterXSize / float(band.GetOverview(i).XSize) for i in range(band.GetOverviewCount())] or [1])
    return coarsest * PREVIEW_OVERVIEW < factor


def preview(p):
    """A small PNG of an export as it will come out (plan's or plan_many's), turned and cut, its first layer of every
    task laid together, the north arrow when asked: the PNG's bytes, or None when it can't be made (an orthophoto
    without red, green and blue, a large layer without overviews, a failure or the deadline). In the web request:
    make() on a job PREVIEW_SIZE px across, which stops its GDAL runs at PREVIEW_DEADLINE"""
    log = logging.getLogger("app.logger")
    parts = p["job"].get("parts") or [p["job"]]
    parts = [part for part in parts if part["layer"] == parts[0]["layer"]]
    if any(part["layer"] == "orthophoto" and not part["preview_of"]["rgb_bands"] for part in parts):
        return None
    grid = _preview_grid(parts)
    res = grid["res"]
    small = []
    for part in parts:
        native = part["preview_of"]["native"][0]
        if _too_large(part["source"], res, native):
            return None
        small.append(dict(part, name="part", format="gtiff-cad", background="transparent", te=None, tr=[res, res],
                          turned={"gt": grid["gt"], "width": grid["width"], "height": grid["height"]},
                          resampling="average" if res >= native else "bilinear", north_arrow=False, zip=False,
                          rgb_bands=part["preview_of"]["rgb_bands"], paint=part["preview_of"]["paint"], boundary=None))
    folder = os.path.join(tmp_folder(), "tweakui-preview-%s" % uuid.uuid4().hex)
    job = {"folder": folder, "name": "preview", "zip": False, "deadline": PREVIEW_DEADLINE, "grace": 2, "poll": 0.02,
           "parts": small,
           "preview": True, "north_arrow": parts[0].get("north_arrow"), "turn": parts[0].get("turn") or 0.0,
           "boundary": None, "srs": parts[0]["srs"], "missed": None}
    try:
        result = make(job)
        if "file" not in result:
            log.warning("TweakUI preview: %s", result.get("error"))
            return None
        with open(result["file"], "rb") as f:
            return f.read()
    except Exception:
        log.exception("TweakUI preview")
        return None
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def make(job, progress_callback=None, should_cancel=None):
    """The export, on WebODM's worker: the GDAL tools and rasterio in a folder of MEDIA_TMP; answers {'file': path},
    or {'error': sentence} with the folder removed. Self-contained: run_function_async sends this function's source
    to the worker, so everything it uses is imported or defined here. Every GDAL run has a deadline (SIGTERM, then
    SIGKILL 10 s later) and is stopped when the job is cancelled; WebODM deletes the folder after 24 hours"""
    import errno
    import json
    import logging
    import math
    import os
    import re
    import shutil
    import subprocess
    import threading
    import time
    import zipfile

    import numpy as np
    import rasterio
    from osgeo import gdal, osr
    from rasterio.enums import ColorInterp
    from rasterio.windows import Window

    log = logging.getLogger("app.logger")

    class Stop(Exception):
        pass

    class ToolFailed(Exception):
        pass

    class Unavailable(Exception):
        """WebODM's raster export, which paints the elevation models and Plant Health, can't be used"""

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
                time.sleep(job.get("poll", 0.25))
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

    def arrow_patch(size, turn):
        """A north arrow, size px square, as RGBA (size, size, 4) uint8: a black kite with a white outline and an
        upright N beyond its tip, pointing to grid north on an image whose up is turn degrees east of it (north is
        turn degrees anticlockwise from up). Drawn four times larger and shrunk, for smooth edges"""
        from PIL import Image, ImageDraw
        big = size * 4
        t = math.radians(turn)

        def at(x, y):
            # A point of the arrow pointing up (x right, y down, in shares of its size from the middle), turned
            return (big * (0.5 + x * math.cos(t) + y * math.sin(t)), big * (0.5 - x * math.sin(t) + y * math.cos(t)))

        img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        draw = ImageDraw.Draw(img)
        draw.polygon([at(0, -0.18), at(0.16, 0.45), at(0, 0.3), at(-0.16, 0.45)], fill=(0, 0, 0, 255),
                     outline=(255, 255, 255, 255), width=max(1, round(big * 0.035)))
        cx, cy = at(0, -0.34)
        w, h = big * 0.075, big * 0.1
        letter = [(cx - w, cy + h), (cx - w, cy - h), (cx + w, cy + h), (cx + w, cy - h)]
        draw.line(letter, fill=(255, 255, 255, 255), width=max(2, round(big * 0.085)), joint="curve")
        draw.line(letter, fill=(0, 0, 0, 255), width=max(1, round(big * 0.04)), joint="curve")
        return np.asarray(img.resize((size, size), Image.LANCZOS))

    def arrow_size(width, height):
        """A north arrow's size and its margin from the corner, for an image: about 8% of its shorter side"""
        size = int(min(max(round(min(width, height) * 0.08), 16), 512))
        return size, max(2, round(size * 0.3))

    def arrow_on(data, turn):
        """The north arrow laid on an image's (count, height, width) uint8 bands, in its top right corner. Changes
        data"""
        arrow_at(data, *arrow_size(data.shape[2], data.shape[1]), turn=turn)

    def north_arrow_on(path, turn):
        """The north arrow drawn on an image file (red, green, blue and maybe alpha): only its corner read and written"""
        with rasterio.open(path, "r+") as dst:
            size, margin = arrow_size(dst.width, dst.height)
            span = size + margin * 2
            window = Window(max(dst.width - span, 0), 0, min(span, dst.width), min(span, dst.height))
            corner = dst.read(window=window)
            # The arrow placed as on the whole image: its size from the image, the corner padded to it
            full = np.zeros((corner.shape[0], span, span), np.uint8)
            full[:, :corner.shape[1], span - corner.shape[2]:] = corner
            if size + margin <= min(dst.width, dst.height):
                arrow_at(full, size, margin, turn)
            dst.write(full[:, :corner.shape[1], span - corner.shape[2]:], window=window)

    def arrow_at(data, size, margin, turn):
        """The arrow laid on bands (count, height, width), size px square, margin px from their top right corner:
        opaque on a transparent background too. Nothing on an image too small for it"""
        if size + margin > min(data.shape[1], data.shape[2]):
            return
        patch = arrow_patch(size, turn).astype(np.float32)
        alpha = patch[:, :, 3] / 255.0
        width = data.shape[2]
        rows, cols = slice(margin, margin + size), slice(width - margin - size, width - margin)
        for i in range(3):
            band = data[i, rows, cols].astype(np.float32)
            data[i, rows, cols] = np.clip(band * (1 - alpha) + patch[:, :, i] * alpha + 0.5, 0, 255).astype(np.uint8)
        if data.shape[0] > 3:
            data[3, rows, cols] = np.maximum(data[3, rows, cols], (alpha * 255 + 0.5).astype(np.uint8))

    def preview_png(images, target):
        """A preview's parts (RGBA files on one grid) laid over each other in order, the north arrow on top when
        asked, as a PNG"""
        from PIL import Image
        out = None
        for image in images:
            with rasterio.open(image) as src:
                data = src.read().astype(np.float32)
            if data.shape[0] < 4:
                data = np.concatenate([data[:3], np.full((1,) + data.shape[1:], 255, np.float32)])
            a = data[3] / 255.0
            if out is None:
                out = np.zeros_like(data)
            under = out[3] / 255.0
            for i in range(3):
                out[i] = data[i] * a + out[i] * (1 - a)
            out[3] = (a + under * (1 - a)) * 255.0
        rgba = np.clip(out + 0.5, 0, 255).astype(np.uint8)
        if job.get("north_arrow"):
            arrow_on(rgba, job.get("turn") or 0.0)
        Image.fromarray(np.moveaxis(rgba, 0, -1), "RGBA").save(target)

    def composite(warped, target, transparent, cad, start, span, solid=False):
        """The warped RGBA laid on white (RGB), or kept RGBA (transparent), window by window. solid: the alpha is
        all or nothing (painted from a mask, which WebODM's JPEG-compressed GeoTIFF blurs at the edges)"""
        with rasterio.open(warped) as src:
            profile = {"driver": "GTiff", "width": src.width, "height": src.height, "count": 4 if transparent else 3,
                       "dtype": "uint8", "crs": src.crs, "transform": src.transform, "compress": "deflate",
                       "predictor": 2, "photometric": "RGB"}
            if cad:
                profile.update(tiled=False, blockysize=16, BIGTIFF="NO")
            else:
                profile.update(tiled=True, blockxsize=512, blockysize=512, BIGTIFF="IF_SAFER")
            # 512 rows at a time, fewer for a very wide image (several float copies of them are held), whole strips
            rows = max(16, min(512, 4000000 // max(src.width, 1) // 16 * 16))
            with rasterio.open(target, "w", **profile) as dst:
                for row in range(0, src.height, rows):
                    check()
                    window = Window(0, row, src.width, min(rows, src.height - row))
                    data = src.read(window=window)
                    rgb = data[:3].astype(np.float32)
                    alpha = data[3].astype(np.float32) / 255.0 if src.count > 3 else np.ones(rgb.shape[1:], np.float32)
                    if solid:
                        alpha = (alpha >= 0.5).astype(np.float32)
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
        turned = part.get("turned")
        if turned:
            # Into a target made first on the turned grid (warp), what is outside the layer left as nodata
            common = ["-r", part["resampling"], "-wo", "NUM_THREADS=ALL_CPUS", "-wo", "INIT_DEST=NO_DATA",
                      "--config", "GDAL_CACHEMAX", "25%"]
            if turned.get("scale"):
                common[4:4] = ["-wo", "XSCALE=%.12g" % turned["scale"][0], "-wo", "YSCALE=%.12g" % turned["scale"][1]]
        else:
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
        layer = part.get("layer", "orthophoto")

        def warp(src, out, options, what, begin, length, ot=None, nodata=None, alpha=False):
            """gdalwarp from src to out (in where): north up from the request's extent, or into a target made first
            on the turned grid (gdalwarp makes only north-up files), with the creation options it would have used.
            alpha: an alpha band out (the source's, or added)"""
            if not turned:
                run(["gdalwarp"] + common + (["-ot", ot] if ot else []) + (["-dstnodata", str(nodata)] if nodata is not None
                    else []) + (["-dstalpha"] if alpha == "add" else []) + [v for o in options for v in ("-co", o)] + [src, out],
                    what, begin, length, cwd=where)
                return
            check()
            source = gdal.Open(src if os.path.isabs(src) else os.path.join(where, src))
            last = source.GetRasterBand(source.RasterCount)
            has_alpha = last.GetColorInterpretation() == gdal.GCI_AlphaBand
            count = source.RasterCount + (1 if alpha == "add" else 0)
            dtype = gdal.GetDataTypeByName(ot) if ot else source.GetRasterBand(1).DataType
            ds = gdal.GetDriverByName("GTiff").Create(os.path.join(where, out), turned["width"], turned["height"], count,
                                                      dtype, list(options))
            if ds is None:
                raise RuntimeError("The turned file couldn't be made: %s" % gdal.GetLastErrorMsg())
            ds.SetGeoTransform(turned["gt"])
            ds.SetProjection(part["srs"])
            for i in range(1, count + 1):
                band = ds.GetRasterBand(i)
                if i <= source.RasterCount:
                    band.SetColorInterpretation(source.GetRasterBand(i).GetColorInterpretation())
                    value = nodata if nodata is not None else source.GetRasterBand(i).GetNoDataValue()
                    if value is not None and not (has_alpha and i == source.RasterCount):
                        band.SetNoDataValue(value)
                else:
                    band.SetColorInterpretation(gdal.GCI_AlphaBand)
            ds = source = None
            alpha_out = alpha == "add" or has_alpha
            run(["gdalwarp"] + common + (["-dstnodata", str(nodata)] if nodata is not None else [])
                + (["-dstalpha"] if alpha_out else []) + [src, out], what, begin, length, cwd=where)

        def finish(rgba, solid, begin):
            """An RGBA image (warped or painted) as the format asks: laid on the background, then a CAD TIFF, a
            JPEG or PNG with its world file, or a KMZ"""
            transparent = part["background"] == "transparent" and fmt != "jpg"
            cad = fmt == "gtiff-cad"
            image = name + ".tif" if cad else "image.tif"
            rest = 100 - begin
            composite(os.path.join(where, rgba), os.path.join(where, image), transparent, cad,
                      *at(begin, rest * 0.65), solid=solid)
            os.remove(os.path.join(where, rgba))
            if part.get("north_arrow"):
                check()
                north_arrow_on(os.path.join(where, image), part.get("turn") or 0.0)
            if cad:
                return [image]
            if fmt in ("jpg", "png"):
                main = name + "." + fmt
                options = ["-co", "QUALITY=90"] if fmt == "jpg" else []
                run(["gdal_translate", "-of", "JPEG" if fmt == "jpg" else "PNG", "-co", "WORLDFILE=YES"] + options
                    + [image, main], "Writing the %s" % fmt.upper(), *at(begin + rest * 0.65, rest * 0.35), cwd=where)
                world = name + (".jgw" if fmt == "jpg" else ".pgw")
                os.replace(os.path.join(where, name + ".wld"), os.path.join(where, world))
                with open(os.path.join(where, name + ".prj"), "w", encoding="utf-8") as f:
                    f.write(esri_wkt(part["srs"]))
                out = [main, world, name + ".prj"]
                # GDAL's sidecar holds the CRS too: QGIS (GDAL) reads the CRS from it, not from the .prj
                if os.path.isfile(os.path.join(where, main + ".aux.xml")):
                    out.append(main + ".aux.xml")
                return out
            main = name + ".kmz"
            run(["gdal_translate", "-of", "KMLSUPEROVERLAY", "-co", "FORMAT=AUTO",
                 "-co", "NAME=%s" % part["title"], image, main], "Writing the KMZ",
                *at(begin + rest * 0.65, rest * 0.35), cwd=where)
            return [main]

        def paint(values, target, begin, span, expression=None, raw=False):
            """WebODM's own raster export on the cut pixels: an elevation model painted with its colour map and
            hillshade, or Plant Health's formula (raw: its Float32 values; else painted with its colour map)"""
            try:
                from app.raster_utils import export_raster
            except (ImportError, AttributeError) as e:
                raise Unavailable("WebODM's raster export isn't available: %s" % e)
            colours = part["paint"] or {}

            def report(_status, perc):
                check()
                progress("Painting", begin + span * min(max(perc, 0), 100) / 100.0)

            opts = {"format": "gtiff" if raw else "gtiff-rgb", "expression": expression,
                    "asset_type": layer if layer in ("dsm", "dtm") else "orthophoto"}
            if not raw:
                opts.update(color_map=colours.get("color_map"), rescale=colours.get("rescale"),
                            hillshade=colours.get("hillshade") if layer in ("dsm", "dtm") else None)
            if turned:
                # WebODM's export reads a turned grid north up (rasterio's boundless windows) and takes its hillshade's
                # pixel size from the transform's a and e: painted on the same pixels north up, the turn put back after
                res = part["tr"][0]
                with rasterio.open(os.path.join(where, values), "r+") as src:
                    src.transform = rasterio.Affine(res, 0, turned["gt"][0], 0, -res, turned["gt"][3])
            try:
                export_raster(os.path.join(where, values), os.path.join(where, target), progress_callback=report,
                              **opts)
            except (Stop, Unavailable):
                raise
            except TypeError as e:
                raise Unavailable("WebODM's raster export isn't available: %s" % e)
            if turned:
                with rasterio.open(os.path.join(where, target), "r+") as dst:
                    dst.transform = rasterio.Affine.from_gdal(*turned["gt"])

        if layer in ("dsm", "dtm"):
            # The elevations cut and resampled (nodata kept out of the averaging), in the output CRS's unit. The first
            # band through a VRT (gdalwarp's -b is GDAL 3.7's, WebODM 3.3.2 has 3.4)
            run(["gdal_translate", "-of", "VRT", "-b", "1", source, "band.vrt"], "Preparing", *at(0, 1), cwd=where)
            warp("band.vrt", "values.tif", ["COMPRESS=DEFLATE", "PREDICTOR=3", "TILED=YES", "BIGTIFF=IF_SAFER"],
                 "Exporting", *at(1, 44), ot="Float32", nodata=part["nodata"])
            values = os.path.join(where, "values.tif")
            with rasterio.open(values, "r+") as dst:
                if part["z_factor"] != 1:
                    for _ji, window in dst.block_windows(1):
                        check()
                        data = dst.read(1, window=window)
                        keep = data != part["nodata"]
                        data[keep] = data[keep] * part["z_factor"]
                        dst.write(data, 1, window=window)
                dst.set_band_unit(1, {"m": "metre", "ft": "foot", "ftUS": "US survey foot"}.get(
                    part["z_unit"], part["z_unit"] or ""))
            if fmt == "gtiff-raw":
                os.replace(values, os.path.join(where, name + ".tif"))
                files.append(name + ".tif")
            elif fmt == "asc":
                run(["gdal_translate", "-of", "AAIGrid", "-co", "DECIMAL_PRECISION=3", "values.tif", name + ".asc"],
                    "Writing the ASCII Grid", *at(45, 55), cwd=where)
                with open(os.path.join(where, name + ".prj"), "w", encoding="utf-8") as f:
                    f.write(esri_wkt(part["srs"]))
                files += [name + ".asc", name + ".prj"]
                if os.path.isfile(os.path.join(where, name + ".asc.aux.xml")):
                    files.append(name + ".asc.aux.xml")
            elif fmt == "xyz":
                # One "x y z" line for each pixel with a value, at the pixel's centre
                with rasterio.open(values) as src, open(os.path.join(where, name + ".xyz"), "w",
                                                        encoding="utf-8") as f:
                    t = src.transform
                    rows = 256
                    # Coordinates in degrees need nine decimals (0.001 degree is about 111 m); elevations keep three
                    numbers = ["%.9f", "%.9f", "%.3f"] if osr.SpatialReference(part["srs"]).IsGeographic() else "%.3f"
                    for row in range(0, src.height, rows):
                        check()
                        window = Window(0, row, src.width, min(rows, src.height - row))
                        data = src.read(1, window=window)
                        ys, xs = np.nonzero(data != part["nodata"])
                        if len(xs):
                            cx = t.c + (xs + 0.5) * t.a
                            cy = t.f + (ys + row + 0.5) * t.e
                            np.savetxt(f, np.column_stack([cx, cy, data[ys, xs]]), fmt=numbers)
                        progress("Writing the points", start + span * (0.45 + 0.55 * min(row + rows, src.height)
                                                                         / float(src.height)))
                with open(os.path.join(where, name + ".prj"), "w", encoding="utf-8") as f:
                    f.write(esri_wkt(part["srs"]))
                files += [name + ".xyz", name + ".prj"]
            else:
                paint("values.tif", "painted.tif", *at(45, 25))
                os.remove(values)
                files += finish("painted.tif", True, 70)
        elif layer == "plant":
            # Every band cut and resampled (with an alpha band), then WebODM's formula on them
            warp(source, "bands.tif", ["COMPRESS=DEFLATE", "TILED=YES", "BIGTIFF=IF_SAFER"], "Exporting", *at(0, 45),
                 alpha="add")
            expression = (part["paint"] or {}).get("expression")
            if fmt == "gtiff-raw":
                paint("bands.tif", name + ".tif", *at(45, 55), expression=expression, raw=True)
                files.append(name + ".tif")
            else:
                paint("bands.tif", "painted.tif", *at(45, 25), expression=expression)
                files += finish("painted.tif", True, 70)
            os.remove(os.path.join(where, "bands.tif"))
        elif fmt == "gtiff-raw":
            main = name + ".tif"
            warp(source, main, ["COMPRESS=DEFLATE", "PREDICTOR=%d" % part["predictor"], "TILED=YES", "BIGTIFF=IF_SAFER"],
                 "Exporting", *at(0, 100))
            files.append(main)
        else:
            r, g, b, a = part["rgb_bands"]
            select = ["gdal_translate", "-of", "VRT", "-b", str(r), "-b", str(g), "-b", str(b)]
            if a:
                select += ["-b", str(a)]
            run(select + [source, "bands.vrt"], "Preparing", *at(0, 1), cwd=where)
            warp("bands.vrt", "warped.tif", ["COMPRESS=DEFLATE", "TILED=YES", "BIGTIFF=IF_SAFER"], "Exporting",
                 *at(1, 65), alpha=False if a else "add")
            files += finish("warped.tif", False, 66)
        return [(os.path.join(where, f), f) for f in files]

    try:
        os.makedirs(folder, exist_ok=True)
        check()
        out = []
        share = 94.0 / len(parts)
        for i, part in enumerate(parts):
            check()
            current.update(source=part["source"], title=part["title"], what=part.get("what", "orthophoto"))
            out += one(part, os.path.join(folder, "part-%d" % (i + 1)), i * share, share)
        current["title"] = ""

        boundary = job.get("boundary") if several else parts[0]["boundary"]
        if boundary:
            check()
            with open(os.path.join(folder, "srs.wkt"), "w", encoding="utf-8") as f:
                f.write(job["srs"] if several else parts[0]["srs"])
            # The GeoJSON keeps the export's name; the DXF is made from a copy without it, since DXF has no such field
            # and a newer GDAL (3.13, in WebODM's Windows app) stops on it where an older one only warned
            for name, properties in (("boundary.geojson", {"name": job["name"]}), ("boundary-shape.geojson", {})):
                with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
                    json.dump({"type": "FeatureCollection", "features": [
                        {"type": "Feature", "properties": properties, "geometry": json.loads(boundary)}]}, f)
            run(["ogr2ogr", "-f", "DXF", "-t_srs", "srs.wkt", "boundary.dxf", "boundary-shape.geojson"],
                "Writing the boundary", 95, 2, cwd=folder)
            out += [(os.path.join(folder, "boundary.dxf"), "boundary.dxf"),
                    (os.path.join(folder, "boundary.geojson"), "boundary.geojson")]
        if job.get("missed"):
            with open(os.path.join(folder, "not-exported.txt"), "w", encoding="utf-8") as f:
                f.write("Not exported:\n" + "".join("- %s\n" % m for m in job["missed"]))
            out.append((os.path.join(folder, "not-exported.txt"), "not-exported.txt"))

        check()
        if job.get("preview"):
            result = os.path.join(folder, "preview.png")
            preview_png([path for path, _name in out], result)
        elif job["zip"]:
            result = os.path.join(folder, job["name"] + ".zip")
            with zipfile.ZipFile(result, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as z:
                for path, arcname in out:
                    check()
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
        log.warning("TweakUI export %s: %s", folder, e, exc_info=not isinstance(e, (Stop, ToolFailed, Unavailable)))
        message = str(e)
        if isinstance(e, (Stop, Unavailable)):
            pass
        elif (isinstance(e, OSError) and e.errno == errno.ENOSPC) or "No space left" in message:
            message = "The server ran out of disk space"
        elif not os.path.isfile(current["source"]):
            message = "The %s is no longer available" % current.get("what", "orthophoto")
        else:
            # The server's folders left out: a path keeps only its file's name
            message = "The export failed: %s" % re.sub(r"(?:[A-Za-z]:)?[\\/](?:[^\s\\/:'\"]+(?: [^\s\\/:'\"]+)*[\\/])+([^\s\\/:'\"]+)", r"\1", message)
        if several and current["title"] and not isinstance(e, Stop):
            message = "%s: %s" % (current["title"], message)
        shutil.rmtree(folder, ignore_errors=True)
        return {"error": message}
