"""The files dev/export-check.py downloaded, as GDAL reads them: size, bands, resolution, CRS, TIFF header (II* a
classic TIFF, II+ a BigTIFF), block size, the alpha or colour at the top-left corner, and what came beside the image
in a zip. Run it with the pinned image's GDAL, without network (the image from dev/webodm.sh):

    docker run --rm --network none -v OUTDIR:/o:ro -v "$PWD/dev:/d:ro" --entrypoint python IMAGE -I /d/export-inspect.py /o
"""
import os
import sys
import tempfile
import zipfile

from osgeo import gdal


def image_of(path):
    """The image to read and the other files beside it (a zip's), or the file itself"""
    if not path.endswith(".zip"):
        return path, []
    folder = tempfile.mkdtemp()
    with zipfile.ZipFile(path) as z:
        z.extractall(folder)
        names = z.namelist()
    image = next(n for n in names if n.endswith((".tif", ".jpg", ".png")))
    return os.path.join(folder, image), sorted(n for n in names if n != image)


def corner(ds):
    if ds.RasterCount == 4:
        alpha = ds.GetRasterBand(4).ReadAsArray()
        return "alpha corner=%d centre=%d" % (alpha[0][0], alpha[alpha.shape[0] // 2][alpha.shape[1] // 2])
    if ds.RasterCount == 3:
        return "corner rgb=%s" % [int(ds.GetRasterBand(i).ReadAsArray(0, 0, 1, 1)[0][0]) for i in (1, 2, 3)]
    return ""


def main(folder):
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if name.endswith(".kmz"):
            with zipfile.ZipFile(path) as z:
                entries = z.namelist()
            print("%s | KMZ: %d entries, doc.kml %s" % (name, len(entries), "doc.kml" in entries))
            continue
        image, beside = image_of(path)
        ds = gdal.Open(image)
        gt = ds.GetGeoTransform()
        srs = ds.GetSpatialRef()
        crs = "%s:%s" % (srs.GetAuthorityName(None), srs.GetAuthorityCode(None)) if srs else "no CRS"
        with open(image, "rb") as f:
            header = f.read(4)
        print("%s | %dx%d, %d bands %s | %.4g x %.4g | %s | %r blocks %s | %s | %s" % (
            name, ds.RasterXSize, ds.RasterYSize, ds.RasterCount, gdal.GetDataTypeName(ds.GetRasterBand(1).DataType),
            gt[1], -gt[5], crs, header, ds.GetRasterBand(1).GetBlockSize(), corner(ds), beside))


if __name__ == "__main__":
    main(sys.argv[1])
