// Downloads the two small open-source face models (OpenCV Zoo, Apache-2.0) into ./models.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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
console.log(`Models ready in ${dir}`);
