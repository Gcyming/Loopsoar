import { performance } from "node:perf_hooks";
import { ChangeGate } from "../packages/shell/src/main/screen/changeGate.ts";
import {
  WorkerScreenFramePipeline,
  type RawSurfaceCapturePort,
} from "../packages/shell/src/main/screen/browserSurface.ts";
import {
  maskSurface,
  nativeBitmapBytes,
  normalizeRgba,
} from "../packages/shell/src/main/screen/mask.ts";

const WIDTH = 1920;
const HEIGHT = 1080;
const SAMPLES = 16;
const MAIN_THREAD_BUDGET_MS = 16;

function fixture(): Uint8Array {
  const data = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    const pixel = offset / 4;
    data[offset] = pixel & 0xff;
    data[offset + 1] = (pixel >> 8) & 0xff;
    data[offset + 2] = (pixel >> 16) & 0xff;
    data[offset + 3] = 255;
  }
  return data;
}

function percentile(values: number[], p: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

const base = fixture();

const syncGate = new ChangeGate({
  encodeJpeg: (surface) => {
    const native = nativeBitmapBytes(surface, "bgra");
    native.fill(0);
    return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  },
});
const syncTimings: number[] = [];
for (let sample = 0; sample < SAMPLES; sample += 1) {
  const raw = new Uint8Array(new ArrayBuffer(base.byteLength));
  raw.set(base);
  const started = performance.now();
  const surface = normalizeRgba({
    width: WIDTH,
    height: HEIGHT,
    stride: WIDTH * 4,
    order: "bgra",
    data: raw,
  });
  maskSurface(surface, [{ x: 180, y: 120, w: 320, h: 72 }], { expand: 2 });
  for (let y = 100; y < 104; y += 1) {
    for (let x = 100; x < 104; x += 1) {
      surface.data[4 * (y * WIDTH + x)] = (sample * 53) & 0xff;
    }
  }
  const decision = syncGate.evaluate(surface, { semanticChange: sample === 0, captureMs: 1.2 });
  if (!decision.emit) throw new Error("sync benchmark fixture deduplicated");
  surface.release();
  syncTimings.push(performance.now() - started);
}

const source: RawSurfaceCapturePort = {
  async captureRaw() {
    const bitmap = new Uint8Array(new ArrayBuffer(base.byteLength));
    bitmap.set(base);
    return {
      epoch: 1,
      identity: { sessionId: "bench", tabId: "tab", contentsId: 1, nav: 1, refs: 1 },
      capturedAt: 0,
      bounds: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
      projection: {
        content: { x: 0, y: 0, w: WIDTH, h: HEIGHT },
        source: { x: 0, y: 0, w: WIDTH, h: HEIGHT },
        unit: "css",
      },
      width: WIDTH,
      height: HEIGHT,
      pixelOrder: "bgra",
      cssMasks: [{ x: 180, y: 120, w: 320, h: 72 }],
      maskExpandPx: 2,
      bitmap,
      captureMs: 1.2,
      release() {
        bitmap.fill(0);
      },
    };
  },
};
const workerPipeline = new WorkerScreenFramePipeline(source, {
  encodeJpegNative: () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
});
const workerLatency: number[] = [];
let maxLoopGap = 0;
let lastTick = performance.now();
let stopTicker = false;
const tick = (): void => {
  const now = performance.now();
  if (now - lastTick > maxLoopGap) maxLoopGap = now - lastTick;
  lastTick = now;
  if (!stopTicker) setImmediate(tick);
};
setImmediate(tick);
for (let sample = 0; sample < SAMPLES; sample += 1) {
  workerPipeline.trigger({ semanticChange: true });
  const started = performance.now();
  const frame = await workerPipeline.capture(1, 0);
  if (!frame) throw new Error("worker benchmark unexpectedly deduplicated");
  frame.release();
  workerLatency.push(performance.now() - started);
}
workerPipeline.dispose();
stopTicker = true;
await new Promise((resolve) => setImmediate(resolve));

const result = {
  samples: SAMPLES,
  size: `${WIDTH}x${HEIGHT}`,
  syncP95Ms: Number(percentile(syncTimings, 0.95).toFixed(2)),
  workerLatencyP95Ms: Number(percentile(workerLatency, 0.95).toFixed(2)),
  mainThreadMaxGapMs: Number(maxLoopGap.toFixed(2)),
  mainThreadBudgetMs: MAIN_THREAD_BUDGET_MS,
};
console.log(JSON.stringify(result));
if (result.mainThreadMaxGapMs > MAIN_THREAD_BUDGET_MS) process.exitCode = 1;
