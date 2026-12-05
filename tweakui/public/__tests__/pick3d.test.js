const pick3d = require("../pick3d");

// A 3D view whose meshes the pointer's ray crosses at `hits` (nearest first, as three.js sorts them); no point cloud
function setup(hits, meshes) {
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = () => ({left: 0, top: 0, width: 800, height: 600});
    const viewer = {
        renderer: {domElement: canvas},
        scene: {pointclouds: [], getActiveCamera: () => ({position: {distanceTo: () => 0}}),
            scene: {traverseVisible(fn) { meshes.forEach(fn); }}}
    };
    const win = {
        THREE: {Raycaster: class { setFromCamera() {} intersectObjects() { return hits; } }, Vector2: class {}},
        Potree: {Utils: {}}
    };
    return {win, viewer};
}

// WebODM 4.1.1's streamed textured model: an NXTObject (under ModelView's modelRoot) whose nodes are meshes; its crop,
// in modelRoot's coordinates, is applied when drawn, so a cropped-away triangle is invisible but still on the ray
function nxtNode(crop, rootOffset) {
    const root = {worldToLocal: p => ({x: p.x - rootOffset.x, y: p.y - rootOffset.y, z: p.z})};
    const nxt = {isNXTObject: true, cropVertices: crop, parent: root};
    return {isMesh: true, parent: nxt};
}

const at = (object, x, y, distance) => ({object, distance, point: {x, y, z: 0, clone() { return {x: this.x, y: this.y, z: this.z}; }}});

test("a pick on the streamed textured model skips what its crop hides and takes the first hit inside it", () => {
    const square = [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 10}, {x: 0, y: 10}];
    // modelRoot moved by (100, 0): a world point is inside when its x is 100 to 110
    const node = nxtNode(square, {x: 100, y: 0});
    const {win, viewer} = setup([at(node, 120, 5, 3), at(node, 105, 5, 7)], [node]);
    const best = pick3d.pick(win, viewer, 400, 300);
    expect(best.point.x).toBe(105);
    expect(best.distance).toBe(7);
});

test("a pick on the streamed textured model with every hit cropped away finds nothing", () => {
    const node = nxtNode([{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 10}], {x: 0, y: 0});
    const {win, viewer} = setup([at(node, 20, 20, 3)], [node]);
    expect(pick3d.pick(win, viewer, 400, 300)).toBeNull();
});

test("a pick on an uncropped streamed model or on the GLB model takes the nearest hit", () => {
    const uncropped = nxtNode(null, {x: 0, y: 0});
    const glb = {isMesh: true, parent: {parent: null}};
    let {win, viewer} = setup([at(uncropped, 50, 50, 2)], [uncropped]);
    expect(pick3d.pick(win, viewer, 400, 300).point.x).toBe(50);
    ({win, viewer} = setup([at(glb, 60, 60, 4)], [glb]));
    expect(pick3d.pick(win, viewer, 400, 300).point.x).toBe(60);
});
