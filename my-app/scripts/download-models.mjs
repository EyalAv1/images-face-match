// Downloads the face models into ./models:
//  - YuNet face detector and SFace recognizer (OpenCV Zoo, Apache-2.0)
//  - ArcFace R50 recognizer from InsightFace's buffalo_l pack (much more accurate;
//    InsightFace licenses its models for non-commercial use). Skip it with SKIP_ARCFACE=1.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { unzipSync } from "fflate";

const dir = process.env.MODEL_DIR || path.join(process.cwd(), "models");
const BASE = "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models";
const MODELS = [
  {
    file: "face_detection_yunet_2023mar.onnx",
    url: `${BASE}/face_detection_yunet/face_detection_yunet_2023mar.onnx`,
    sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
  },
  {
    file: "face_recognition_sface_2021dec.onnx",
    url: `${BASE}/face_recognition_sface/face_recognition_sface_2021dec.onnx`,
    sha256: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
  },
];

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

fs.mkdirSync(dir, { recursive: true });
for (const m of MODELS) {
  const target = path.join(dir, m.file);
  if (fs.existsSync(target) && sha(fs.readFileSync(target)) === m.sha256) {
    console.log(`ok   ${m.file}`);
    continue;
  }
  console.log(`get  ${m.file}`);
  const res = await fetch(m.url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${m.url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha(buf) !== m.sha256) throw new Error(`Checksum mismatch for ${m.file}`);
  fs.writeFileSync(target, buf);
}

// ArcFace (only the recognizer file from the ~290 MB pack is kept)
const ARCFACE = {
  file: "w600k_r50.onnx",
  url: "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip",
  sha256: "4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43",
};
const arcTarget = path.join(dir, ARCFACE.file);
if (process.env.SKIP_ARCFACE === "1") {
  console.log("skip ArcFace (SKIP_ARCFACE=1); the app will use SFace");
} else if (fs.existsSync(arcTarget) && sha(fs.readFileSync(arcTarget)) === ARCFACE.sha256) {
  console.log(`ok   ${ARCFACE.file}`);
} else {
  console.log(`get  ${ARCFACE.file} (downloads ~290 MB once)`);
  const res = await fetch(ARCFACE.url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${ARCFACE.url}`);
  const zip = new Uint8Array(await res.arrayBuffer());
  const files = unzipSync(zip, { filter: (f) => f.name.endsWith(ARCFACE.file) });
  const entry = Object.values(files)[0];
  if (!entry) throw new Error(`${ARCFACE.file} not found in the downloaded pack`);
  const buf = Buffer.from(entry);
  if (sha(buf) !== ARCFACE.sha256) throw new Error(`Checksum mismatch for ${ARCFACE.file}`);
  fs.writeFileSync(arcTarget, buf);
  console.log(`ok   ${ARCFACE.file}`);
}
console.log(`Models ready in ${dir}`);
