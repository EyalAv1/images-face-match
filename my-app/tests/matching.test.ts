import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { decodeImage, getEngine } from "@/lib/face/engine";
import { findMatches, getIndexStatus, getPhoto, resetIndexCache, syncIndex } from "@/lib/face-index";
import { setStorage } from "@/lib/storage";
import { LocalFolderStorage } from "@/lib/storage/local";

const fixtures = path.join(__dirname, "fixtures");
const hasModels = fs.existsSync(path.join(process.cwd(), "models", "face_recognition_sface_2021dec.onnx"));

// The "wedding folder": every fixture except the selfie.
const gallery = fs.mkdtempSync(path.join(os.tmpdir(), "gallery-"));
for (const f of ["obama2.jpg", "biden.jpg", "two_people.jpg"]) fs.copyFileSync(path.join(fixtures, f), path.join(gallery, f));

describe.skipIf(!hasModels)("face matching end to end", () => {
  beforeAll(async () => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "data-"));
    setStorage(new LocalFolderStorage(gallery));
    resetIndexCache();
    await syncIndex({ log: () => {} });
  });

  it("indexes every face in the folder", () => {
    const s = getIndexStatus();
    expect(s.photos).toBe(3);
    expect(s.faces).toBeGreaterThanOrEqual(4);
  });

  const selfie = async (file: string) => {
    const engine = await getEngine();
    const faces = await engine.analyze(await decodeImage(fs.readFileSync(path.join(fixtures, file)), 1280));
    expect(faces.length).toBeGreaterThan(0);
    return faces[0].embedding;
  };

  it("returns only the photos the person is in", async () => {
    const names = findMatches(await selfie("obama.jpg")).map((k) => getPhoto(k)!.name).sort();
    expect(names).toEqual(["obama2.jpg", "two_people.jpg"]);
  });

  it("does not return someone else's photos", async () => {
    const names = findMatches(await selfie("obama_small.jpg")).map((k) => getPhoto(k)!.name);
    expect(names).not.toContain("biden.jpg");
  });
});
