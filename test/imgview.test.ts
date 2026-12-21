import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  advance, bytesLabel, clampPan, clampZoom, fitScale, flip, frameLabel, frameMs, HOST_EXTS, IMG_EXTS, isImageFile, isVectorPath,
  kindLabel, MAX_ZOOM, MIN_ZOOM, mayAnimate, newView, pixelAt, placeIn, rotate, samePath, sortImages, stepIndex, stepSpeed,
  stepZoom, thumbWay, totalMs, transformOf, turned, uriBytes, wheelFactor, zoomAt, zoomLabel, type View,
} from "../src/imgview";

const stage = { w: 1000, h: 800 };
const at = (p: Partial<View>): View => ({ ...newView(), ...p });

describe("fitting a picture to the stage", () => {
  it("shrinks a large picture to the stage, less the padding, on its tighter axis", () => {
    expect(fitScale({ w: 4000, h: 1000 }, stage, 0)).toBeCloseTo((1000 - 48) / 4000);
    expect(fitScale({ w: 1000, h: 4000 }, stage, 0)).toBeCloseTo((800 - 48) / 4000);
  });
  it("never blows a small bitmap up, but lets a vector fill the stage", () => {
    expect(fitScale({ w: 32, h: 32 }, stage, 0)).toBe(1);
    expect(fitScale({ w: 100, h: 50 }, stage, 0, true)).toBeCloseTo((1000 - 48) / 100);
    expect(isVectorPath("/a/logo.SVG")).toBe(true);
    expect(isVectorPath("/a/logo.png")).toBe(false);
  });
  it("fits the turned footprint after a quarter turn", () => {
    expect(turned({ w: 4000, h: 1000 }, 90)).toEqual({ w: 1000, h: 4000 });
    expect(fitScale({ w: 4000, h: 1000 }, stage, 90)).toBeCloseTo((800 - 48) / 4000);
  });
  it("answers 1 for a picture with no size rather than dividing by zero", () => {
    expect(fitScale({ w: 0, h: 0 }, stage, 0)).toBe(1);
  });
});

describe("zoom", () => {
  it("clamps to the range and mends a non-number", () => {
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(NaN)).toBe(1);
  });
  it("steps to the next stop strictly past the current zoom", () => {
    expect(stepZoom(1, 1)).toBe(1.5);
    expect(stepZoom(1.1, 1)).toBe(1.5);
    expect(stepZoom(1, -1)).toBeCloseTo(2 / 3);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });
  it("turns a wheel into a factor: down zooms out, up zooms in, a pinch counts for more", () => {
    expect(wheelFactor(100, false)).toBeLessThan(1);
    expect(wheelFactor(-100, false)).toBeGreaterThan(1);
    expect(wheelFactor(-10, true)).toBeGreaterThan(wheelFactor(-10, false));
    expect(wheelFactor(1e9, false)).toBe(wheelFactor(300, false));
  });
  it("keeps the point under the pointer where it was", () => {
    const img = { w: 2000, h: 2000 };
    const v = at({ scale: 1 });
    const px = 200, py = -100;
    const before = pixelAt(v, img, px, py)!;
    const after = pixelAt(zoomAt(v, 2, px, py, img, stage), img, px, py)!;
    expect(after).toEqual(before);
  });
  it("labels small zooms with a decimal", () => {
    expect(zoomLabel(1)).toBe("100%");
    expect(zoomLabel(0.05)).toBe("5%");
    expect(zoomLabel(0.0234)).toBe("2.3%");
    expect(zoomLabel(2 / 3)).toBe("67%");
  });
});

describe("panning", () => {
  it("centres a picture that fits on that axis", () => {
    expect(clampPan(at({ x: 50, y: 50 }), { w: 100, h: 100 }, stage)).toMatchObject({ x: 0, y: 0 });
  });
  it("lets a large picture move until its edge meets the stage's", () => {
    const v = clampPan(at({ x: 5000, y: -5000 }), { w: 3000, h: 2000 }, stage);
    expect(v.x).toBe((3000 - 1000) / 2);
    expect(v.y).toBe(-(2000 - 800) / 2);
  });
  it("measures the turned footprint", () => {
    const v = clampPan(at({ rot: 90, x: 5000, y: 5000 }), { w: 3000, h: 500 }, stage);
    expect(v.x).toBe(0);
    expect(v.y).toBe((3000 - 800) / 2);
  });
});

describe("the pixel under the pointer", () => {
  const img = { w: 200, h: 100 };
  it("reads the centre and the corners at 1:1", () => {
    expect(pixelAt(at({}), img, 0, 0)).toEqual({ x: 100, y: 50 });
    expect(pixelAt(at({}), img, -100, -50)).toEqual({ x: 0, y: 0 });
    expect(pixelAt(at({}), img, 99.5, 49.5)).toEqual({ x: 199, y: 99 });
    expect(pixelAt(at({}), img, 101, 0)).toBeNull();
  });
  it("undoes zoom and pan", () => {
    expect(pixelAt(at({ scale: 4, x: 40 }), img, 40 - 400, -200)).toEqual({ x: 0, y: 0 });
  });
  it("undoes a quarter turn: the picture's top-left is at the screen's top-right", () => {
    expect(pixelAt(at({ rot: 90 }), img, 49.5, -99.5)).toEqual({ x: 0, y: 0 });
  });
  it("undoes a mirror", () => {
    expect(pixelAt(at({ flipX: true }), img, -99.5, 0)).toEqual({ x: 199, y: 50 });
  });
});

describe("turning and mirroring", () => {
  it("walks the quarter turns both ways and recentres", () => {
    expect(rotate(at({ x: 9 }), 1)).toMatchObject({ rot: 90, x: 0 });
    expect(rotate(at({}), -1).rot).toBe(270);
    expect(rotate(at({ rot: 270 }), 1).rot).toBe(0);
  });
  it("mirrors across the screen's axis whatever the turn", () => {
    expect(flip(at({}), "h")).toMatchObject({ flipX: true, flipY: false });
    expect(flip(at({ rot: 90 }), "h")).toMatchObject({ flipX: false, flipY: true });
    expect(flip(at({ rot: 90 }), "v")).toMatchObject({ flipX: true, flipY: false });
  });
  it("writes one transform in the order the layout expects", () => {
    expect(transformOf(at({ scale: 2, x: 1.234, y: -5, rot: 90, flipX: true }))).toBe("translate(1.23px, -5px) rotate(90deg) scale(-2, 2)");
  });
});

describe("a folder of pictures", () => {
  it("sorts the way a file manager does: numbers by value, case aside", () => {
    const got = sortImages([{ path: "/a/shot-10.png" }, { path: "/a/Shot-2.png" }, { path: "/a/shot-1.png" }]).map((e) => e.path);
    expect(got).toEqual(["/a/shot-1.png", "/a/Shot-2.png", "/a/shot-10.png"]);
  });
  it("matches one path in two spellings", () => {
    expect(samePath("E:/repo/a.png", "E:\\repo\\a.png")).toBe(true);
    expect(samePath("e:/Repo/A.png", "E:\\repo\\a.png")).toBe(true);
    expect(samePath("/a/b.png", "/a/c.png")).toBe(false);
  });
  it("finds the opened picture in its folder's listing", () => {
    const r = placeIn([{ path: "C:\\d\\b.png", bytes: 2 }, { path: "C:\\d\\a.png", bytes: 1 }], "C:/d/b.png");
    expect(r.at).toBe(1);
    expect(r.list.map((e) => e.bytes)).toEqual([1, 2]);
  });
  it("prefers the exact spelling where two files differ only in case", () => {
    const r = placeIn([{ path: "/d/Shot.png", bytes: 1 }, { path: "/d/shot.png", bytes: 2 }], "/d/shot.png");
    expect(r.list[r.at].bytes).toBe(2);
  });
  it("puts back a picture the listing missed", () => {
    const r = placeIn([{ path: "/d/a.png", bytes: 1 }, { path: "/d/c.png", bytes: 1 }], "/d/b.png");
    expect(r.list.map((e) => e.path)).toEqual(["/d/a.png", "/d/b.png", "/d/c.png"]);
    expect(r.at).toBe(1);
  });
  it("steps round the ends", () => {
    expect(stepIndex(2, 3, 1)).toBe(0);
    expect(stepIndex(0, 3, -1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });
});

describe("the status line", () => {
  it("sizes files", () => {
    expect(bytesLabel(-1)).toBe("");
    expect(bytesLabel(512)).toBe("512 B");
    expect(bytesLabel(1536)).toBe("1.5 KB");
    expect(bytesLabel(200 * 1024)).toBe("200 KB");
    expect(bytesLabel(3.25 * 1024 * 1024)).toBe("3.3 MB");
  });
  it("names the kind from the extension", () => {
    expect(kindLabel("/a/b.jpg")).toBe("JPEG");
    expect(kindLabel("/a/b.Png")).toBe("PNG");
    expect(kindLabel("/a/b.jfif")).toBe("JPEG");
    expect(kindLabel("/a/b.tif")).toBe("TIFF");
    expect(kindLabel("/a/b")).toBe("");
  });
  it("estimates a data URI's payload", () => {
    expect(uriBytes("data:image/png;base64,AAAA")).toBe(3);
  });
});

// imaging.rs decides what a picture is and how it travels; these lists are its mirror.
const RS = readFileSync(new URL("../src-tauri/src/imaging.rs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const rsExts = (fn: string): string[] => {
  const body = RS.slice(RS.indexOf(`fn ${fn}(`), RS.indexOf("\n}\n", RS.indexOf(`fn ${fn}(`)));
  return [...body.matchAll(/"([a-z0-9]+)"(?=\s*(?:\||=>|\)))/g)].map((m) => m[1]);
};

describe("which files are pictures", () => {
  it("is imaging.rs's list, both ways", () => {
    expect([...IMG_EXTS].sort()).toEqual([...new Set(rsExts("way_of"))].sort());
  });
  it("thumbnails on the host exactly what imaging.rs decodes", () => {
    const convert = [...RS.slice(RS.indexOf("fn way_of(")).matchAll(/^\s*((?:"[a-z]+"\s*\|?\s*)+)=> Convert/gm)][0][1];
    const host = [...new Set([...rsExts("host_decodes"), ...[...convert.matchAll(/"([a-z]+)"/g)].map((m) => m[1])])];
    expect([...HOST_EXTS].sort()).toEqual(host.sort());
  });
  it("reads the name past a query or an anchor, in any case", () => {
    expect(isImageFile("/a/scan.TIFF")).toBe(true);
    expect(isImageFile("/a/b.png#top")).toBe(true);
    expect(isImageFile("C:\\C#\\shots\\a.png")).toBe(true);
    expect(isImageFile("/F#/x?/a.svg")).toBe(true);
    expect(isImageFile("/a/b.pngx")).toBe(false);
  });
  it("gets each thumbnail where it is cheapest", () => {
    expect(thumbWay("/a/b.jpg", 30e6)).toBe("host");
    expect(thumbWay("/a/b.tga", 1)).toBe("host");
    expect(thumbWay("/a/logo.svg", 2000)).toBe("webview");
    expect(thumbWay("/a/p.heic", 40e6)).toBe("none");
    expect(thumbWay("/a/p.avif", -1)).toBe("none");
    expect(thumbWay("/a/p.avif", -1, true)).toBe("webview");
  });
  it("asks about frames only of the kinds that have them", () => {
    expect(["a.gif", "a.png", "a.apng", "a.WEBP"].every(mayAnimate)).toBe(true);
    expect(mayAnimate("a.jpg")).toBe(false);
  });
});

describe("playing an animation", () => {
  const d = [100, 50, 0];
  it("times a frame as browsers do", () => {
    expect(frameMs(0)).toBe(100);
    expect(frameMs(10)).toBe(100);
    expect(frameMs(20)).toBe(20);
    expect(totalMs(d)).toBe(250);
  });
  it("moves on frame by frame and loops", () => {
    expect(advance(d, 0, 0, 99)).toEqual({ i: 0, into: 99 });
    expect(advance(d, 0, 0, 100)).toEqual({ i: 1, into: 0 });
    expect(advance(d, 0, 0, 160)).toEqual({ i: 2, into: 10 });
    expect(advance(d, 2, 90, 15)).toEqual({ i: 0, into: 5 });
  });
  it("skips whole loops after a long gap", () => {
    expect(advance(d, 0, 0, 250 * 1000 + 120)).toEqual({ i: 1, into: 20 });
  });
  it("holds a single frame still", () => {
    expect(advance([40], 0, 0, 500)).toEqual({ i: 0, into: 0 });
  });
  it("steps speed within its stops", () => {
    expect(stepSpeed(1, 1)).toBe(2);
    expect(stepSpeed(4, 1)).toBe(4);
    expect(stepSpeed(0.25, -1)).toBe(0.25);
    expect(stepSpeed(3, -1)).toBe(0.5);
  });
  it("says which frame and when", () => {
    expect(frameLabel(d, 1)).toBe("2 / 3 · 0.10 s / 0.25 s");
  });
});
