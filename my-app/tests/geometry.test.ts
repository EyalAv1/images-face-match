import { describe, expect, it } from "vitest";
import { DetectedFace, makeTiles, nms, similarityTransform } from "@/lib/face/geometry";

const face = (x: number, y: number, s: number, score: number): DetectedFace => ({ x, y, w: s, h: s, score, landmarks: [] });

describe("geometry", () => {
  it("nms keeps the best of overlapping boxes", () => {
    const kept = nms([face(0, 0, 100, 0.8), face(5, 5, 100, 0.95), face(300, 300, 50, 0.9)], 0.3);
    expect(kept.map((f) => f.score)).toEqual([0.95, 0.9]);
  });

  it("similarity transform recovers a known rotation/scale/shift", () => {
    const src: [number, number][] = [[0, 0], [10, 0], [0, 10], [7, 3]];
    const ang = 0.3, sc = 2, tx = 5, ty = -4;
    const dst = src.map(([x, y]) => [sc * (Math.cos(ang) * x - Math.sin(ang) * y) + tx, sc * (Math.sin(ang) * x + Math.cos(ang) * y) + ty] as [number, number]);
    const [a, b, ox, oy] = similarityTransform(src, dst);
    expect(a).toBeCloseTo(sc * Math.cos(ang), 6);
    expect(b).toBeCloseTo(sc * Math.sin(ang), 6);
    expect(ox).toBeCloseTo(tx, 6);
    expect(oy).toBeCloseTo(ty, 6);
  });

  it("tiles cover the whole image", () => {
    const tiles = makeTiles(1600, 1000, 800, 200);
    expect(tiles.length).toBeGreaterThan(1);
    expect(Math.max(...tiles.map((t) => t.x + t.size))).toBe(1600);
    expect(Math.max(...tiles.map((t) => t.y + t.size))).toBeGreaterThanOrEqual(1000);
    expect(makeTiles(500, 500, 800, 200)).toEqual([]);
  });
});
