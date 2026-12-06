"""The files dev/export-check.py downloaded, as GDAL reads them: size, bands, resolution, CRS, TIFF header (II* a
classic TIFF, II+ a BigTIFF), block size, the alpha or colour at the top-left corner (a single band's range and unit),
each image in a zip and what came beside them, and an XYZ file's points. Run it with the pinned image's GDAL, without network (the image from dev/webodm.sh):

    docker run --rm --network none -v OUTDIR:/o:ro -v "$PWD/dev:/d:ro" --entrypoint python IMAGE -I /d/export-inspect.py /o
"""
import math
import os
import sys
import tempfile
import zipfile

from osgeo import gdal


IMAGES = (".tif", ".jpg", ".png", ".asc", ".xyz")


def images_of(path):
    """The images to read and the other files beside them (a zip's), or the file itself"""
    if not path.endswith(".zip"):
        return [path], []
    folder = tempfile.mkdtemp()
    with zipfile.ZipFile(path) as z:
        z.extractall(folder)
        names = z.namelist()
    images = [n for n in names if n.endswith(IMAGES)]
    return [os.path.join(folder, n) for n in images], sorted(n for n in names if n not in images)


def corner(ds):
    if ds.RasterCount == 4:
        alpha = ds.GetRasterBand(4).ReadAsArray()
        return "alpha corner=%d centre=%d" % (alpha[0][0], alpha[alpha.shape[0] // 2][alpha.shape[1] // 2])
    if ds.RasterCount == 3:
        return "corner rgb=%s" % [int(ds.GetRasterBand(i).ReadAsArray(0, 0, 1, 1)[0][0]) for i in (1, 2, 3)]
    if ds.RasterCount == 1:
        band = ds.GetRasterBand(1)
        low, high = band.ComputeRasterMinMax(False)
        return "range %.3f to %.3f, nodata %s, unit %r" % (low, high, band.GetNoDataValue(), band.GetUnitType())
    return ""


def points(path):
    """An XYZ file's point count and first point (GDAL reads only a full grid)"""
    with open(path) as f:
        first = f.readline().strip()
        count = 1 + sum(1 for _ in f)
    return "%d points, first %r" % (count, first)


def main(folder):
    gdal.UseExceptions()
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if os.path.isdir(path) or not name.endswith(IMAGES + (".zip", ".kmz")):
            continue
        if name.endswith(".kmz"):
            with zipfile.ZipFile(path) as z:
                entries = z.namelist()
            print("%s | KMZ: %d entries, doc.kml %s" % (name, len(entries), "doc.kml" in entries))
            continue
        images, beside = images_of(path)
        if beside:
            print("%s | beside: %s" % (name, beside))
        for image in images:
            label = name if image == path else "%s: %s" % (name, os.path.basename(image))
            if image.endswith(".xyz"):
                print("%s | %s" % (label, points(image)))
                continue
            ds = gdal.Open(image)
            gt = ds.GetGeoTransform()
            srs = ds.GetSpatialRef()
            crs = "%s:%s" % (srs.GetAuthorityName(None), srs.GetAuthorityCode(None)) if srs else "no CRS"
            with open(image, "rb") as f:
                header = f.read(4)
            # A turned grid (rotation terms): its pixel size and the bearing of its up from grid north
            res = "%.4g x %.4g" % (gt[1], -gt[5])
            if gt[2] or gt[4]:
                res = "%.4g, turned %.4g deg" % (math.hypot(gt[1], gt[4]), math.degrees(math.atan2(-gt[4], gt[1])))
            print("%s | %dx%d, %d bands %s | %s | %s | %r blocks %s | %s" % (
                label, ds.RasterXSize, ds.RasterYSize, ds.RasterCount,
                gdal.GetDataTypeName(ds.GetRasterBand(1).DataType), res, crs, header,
                ds.GetRasterBand(1).GetBlockSize(), corner(ds)))


if __name__ == "__main__":
    main(sys.argv[1])
