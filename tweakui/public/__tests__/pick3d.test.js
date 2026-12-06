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

// A point cloud cropped by WebODM (its material's cropVertices, in the scene's coordinates, which only its drawing
// applies), and Potree's pick, which renders through the cloud's pick material (made on its first pick): it answers
// `inside` when that material has the crop, else `outside`, and records the crop each pick saw
function croppedCloud(crop, inside, outside) {
    const cloud = {visible: true, material: {cropVertices: crop}};
    const seen = [];
    const getMousePointCloudIntersection = (mouse, camera, viewer, clouds) => {
        const pc = clouds[0];
        if (!pc.pickState) pc.pickState = {material: {}};
        const cropped = !!pc.pickState.material.cropVertices;
        seen.push(pc.pickState.material.cropVertices);
        const at = cropped ? inside : outside;
        return at && {location: at, pointcloud: pc};
    };
    return {cloud, seen, getMousePointCloudIntersection};
}

function withCloud(c) {
    const {win, viewer} = setup([], []);
    viewer.scene.pointclouds = [c.cloud];
    viewer.scene.getActiveCamera = () => ({position: {distanceTo: p => p.z}});
    win.Potree.Utils.getMousePointCloudIntersection = c.getMousePointCloudIntersection;
    return {win, viewer};
}

const square = [{x: 0, y: 0}, {x: 10, y: 0}, {x: 10, y: 10}, {x: 0, y: 10}];

test("a pick on a cropped point cloud sees only what the crop shows, and gives Potree's pick material its crop back", () => {
    const c = croppedCloud(square, {x: 5, y: 5, z: 9}, {x: 20, y: 5, z: 4});
    const {win, viewer} = withCloud(c);
    expect(pick3d.pick(win, viewer, 400, 300).point).toEqual({x: 5, y: 5, z: 9});
    // The first pick makes the material, so it picks again with the crop
    expect(c.seen[c.seen.length - 1]).toBe(square);
    expect(c.cloud.pickState.material.cropVertices).toBeUndefined();
    c.seen.length = 0;
    expect(pick3d.pick(win, viewer, 400, 300).point.x).toBe(5);
    expect(c.seen).toEqual([square]);
    expect(c.cloud.pickState.material.cropVertices).toBeUndefined();
});

test("a point-cloud hit outside the crop is dropped, whatever Potree's pick answers", () => {
    // A Potree whose pick ignores its material's crop
    const c = croppedCloud(square, {x: 30, y: 5, z: 2}, {x: 30, y: 5, z: 2});
    const {win, viewer} = withCloud(c);
    expect(pick3d.pick(win, viewer, 400, 300)).toBeNull();
});

test("a pick on an uncropped point cloud takes Potree's hit and leaves its pick material alone", () => {
    const c = croppedCloud(undefined, null, {x: 50, y: 5, z: 3});
    const {win, viewer} = withCloud(c);
    expect(pick3d.pick(win, viewer, 400, 300).point.x).toBe(50);
    expect(c.seen).toEqual([undefined]);
});
