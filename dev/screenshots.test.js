const {noPlaceNames} = require("./screenshots");

describe("noPlaceNames", () => {
    test("drops the labels layer from a Google Maps Hybrid tile, keeping the satellite layer and the tile", () => {
        expect(noPlaceNames("https://mt1.google.com/vt/lyrs=s,h&x=268&y=389&z=10"))
            .toBe("https://mt1.google.com/vt/lyrs=s&x=268&y=389&z=10");
    });

    test("leaves other basemaps' tiles as they are", () => {
        for (const url of [
            "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/10/389/268",
            "https://tile.openstreetmap.org/10/268/389.png",
            "https://mt0.google.com/vt/lyrs=s&x=268&y=389&z=10",
        ]) expect(noPlaceNames(url)).toBe(url);
    });

    test("does not touch a URL that only mentions the hybrid layer elsewhere", () => {
        const url = "https://example.com/proxy?u=mt0.google.com/vt/lyrs=s,h&x=1&y=1&z=1";
        expect(noPlaceNames(url)).toBe(url);
    });
});
