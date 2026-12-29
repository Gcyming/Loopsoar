import { performance } from "node:perf_hooks";
import { parentPort } from "node:worker_threads";

const THUMB_WIDTH = 96;
const THUMB_HEIGHT = 60;
const MEAN_THRESHOLD = 1.5;
const BLOCK_SIZE = 4;
const BLOCK_THRESHOLD = 6;
const HEARTBEAT_MS = 2_000;
const ACTIVE_WINDOW_MS = 2_000;
const INTERACTION_WINDOW_MS = 300;
const MASK_FILL = [17, 24, 39, 255];
const MAX_DIMENSION = 16_384;
const MAX_PIXELS = 50_000_000;

let previous;
let lastEmittedAt;
let lastChangeAt;
let interactionUntil = Number.NEGATIVE_INFINITY;

function clearPrevious() {
  if (!previous) return;
  previous.full.fill(0);
  previous.thumb.fill(0);
  previous = undefined;
}

function resetState() {
  clearPrevious();
  lastEmittedAt = undefined;
  lastChangeAt = undefined;
  interactionUntil = Number.NEGATIVE_INFINITY;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function validBounds(bounds) {
  return bounds &&
    finiteNumber(bounds.width) &&
    finiteNumber(bounds.height) &&
    bounds.width > 0 &&
    bounds.height > 0;
}

function convertMasks(rects, bounds, width, height, expand) {
  if (!Array.isArray(rects)) throw new Error("MASK: 遮罩列表非法");
  if (!Number.isSafeInteger(expand) || expand < 0) throw new Error("MASK: expand 非法");
  const scaleX = width / bounds.width;
  const scaleY = height / bounds.height;
  return rects.map((rect) => {
    if (
      !rect ||
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      !Number.isFinite(rect.w) ||
      !Number.isFinite(rect.h) ||
      rect.w <= 0 ||
      rect.h <= 0 ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.x + rect.w > bounds.width + 1e-6 ||
      rect.y + rect.h > bounds.height + 1e-6
    ) {
      throw new Error("MASK: 遮罩越界或错位");
    }
    const left = Math.max(0, Math.min(width, Math.floor(rect.x * scaleX)));
    const top = Math.max(0, Math.min(height, Math.floor(rect.y * scaleY)));
    const right = Math.max(0, Math.min(width, Math.ceil((rect.x + rect.w) * scaleX)));
    const bottom = Math.max(0, Math.min(height, Math.ceil((rect.y + rect.h) * scaleY)));
    if (right <= left || bottom <= top) throw new Error("MASK: 遮罩投影为空");
    const x = Math.max(0, left - expand);
    const y = Math.max(0, top - expand);
    const x2 = Math.min(width, right + expand);
    const y2 = Math.min(height, bottom + expand);
    return { x, y, w: x2 - x, h: y2 - y };
  });
}

function applyMask(pixels, width, height, rects) {
  for (const rect of rects) {
    for (let y = rect.y; y < rect.y + rect.h; y += 1) {
      const row = y * width * 4;
      for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        const offset = row + x * 4;
        pixels[offset] = MASK_FILL[0];
        pixels[offset + 1] = MASK_FILL[1];
        pixels[offset + 2] = MASK_FILL[2];
        pixels[offset + 3] = MASK_FILL[3];
      }
    }
  }
}

function thumbnailSize(width, height) {
  const scale = Math.min(THUMB_WIDTH / width, THUMB_HEIGHT / height, 1);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function grayFrame(pixels, width, height) {
  const size = width * height;
  const full = new Uint8Array(size);
  let sum = 0;
  let max = 0;
  for (let pixel = 0; pixel < size; pixel += 1) {
    const offset = pixel * 4;
    const alpha = pixels[offset + 3];
    const luminance = Math.round(
      (pixels[offset] * 0.299 + pixels[offset + 1] * 0.587 + pixels[offset + 2] * 0.114) *
      alpha / 255,
    );
    full[pixel] = luminance;
    sum += luminance;
    if (luminance > max) max = luminance;
  }
  const thumbSize = thumbnailSize(width, height);
  const thumb = new Uint8Array(thumbSize.width * thumbSize.height);
  for (let ty = 0; ty < thumbSize.height; ty += 1) {
    const y0 = Math.floor(ty * height / thumbSize.height);
    const y1 = Math.max(y0 + 1, Math.ceil((ty + 1) * height / thumbSize.height));
    for (let tx = 0; tx < thumbSize.width; tx += 1) {
      const x0 = Math.floor(tx * width / thumbSize.width);
      const x1 = Math.max(x0 + 1, Math.ceil((tx + 1) * width / thumbSize.width));
      let total = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        const row = y * width;
        for (let x = x0; x < x1; x += 1) {
          total += full[row + x];
          count += 1;
        }
      }
      thumb[ty * thumbSize.width + tx] = Math.round(total / Math.max(1, count));
    }
  }
  return {
    frame: {
      width,
      height,
      full,
      thumb,
      thumbWidth: thumbSize.width,
      thumbHeight: thumbSize.height,
    },
    black: sum / size < 2 && max < 8,
  };
}

function normalizeIgnoreRects(rects, width, height) {
  if (rects === undefined) return undefined;
  if (!Array.isArray(rects)) throw new Error("GEOMETRY: ignoreRects 非法");
  return rects.map((rect) => {
    if (
      !rect ||
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      !Number.isFinite(rect.w) ||
      !Number.isFinite(rect.h) ||
      rect.w <= 0 ||
      rect.h <= 0 ||
      rect.x < 0 ||
      rect.y < 0 ||
      rect.x + rect.w > width ||
      rect.y + rect.h > height
    ) {
      throw new Error("GEOMETRY: ignoreRects 越界");
    }
    return { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  });
}

function blockIgnored(x, y, width, height, rects) {
  if (!rects?.length) return false;
  return rects.some(
    (rect) =>
      x >= rect.x &&
      y >= rect.y &&
      x + width <= rect.x + rect.w &&
      y + height <= rect.y + rect.h,
  );
}

function visualChange(current, prior, ignoreRects) {
  if (current.width !== prior.width || current.height !== prior.height) return true;
  let thumbnailDelta = 0;
  for (let i = 0; i < current.thumb.length; i += 1) {
    thumbnailDelta += Math.abs(current.thumb[i] - prior.thumb[i]);
  }
  if (thumbnailDelta / current.thumb.length >= MEAN_THRESHOLD) return true;
  for (let y = 0; y < current.height; y += BLOCK_SIZE) {
    const blockHeight = Math.min(BLOCK_SIZE, current.height - y);
    for (let x = 0; x < current.width; x += BLOCK_SIZE) {
      const blockWidth = Math.min(BLOCK_SIZE, current.width - x);
      if (blockIgnored(x, y, blockWidth, blockHeight, ignoreRects)) continue;
      let currentSum = 0;
      let previousSum = 0;
      for (let row = y; row < y + blockHeight; row += 1) {
        const offset = row * current.width + x;
        for (let column = 0; column < blockWidth; column += 1) {
          currentSum += current.full[offset + column];
          previousSum += prior.full[offset + column];
        }
      }
      const count = blockWidth * blockHeight;
      if (Math.abs(currentSum - previousSum) / count > BLOCK_THRESHOLD) return true;
    }
  }
  return false;
}

function nextDelay(now) {
  if (now < interactionUntil) return 50;
  if (lastChangeAt !== undefined && now - lastChangeAt < ACTIVE_WINDOW_MS) return 100;
  return 500;
}

function processFrame(message) {
  const started = performance.now();
  const context = message.context ?? {};
  if (context.interacting === true) {
    interactionUntil = Math.max(interactionUntil, started + INTERACTION_WINDOW_MS);
  }
  const pixels = message?.bitmap;
  let nativePixels;
  const width = message?.width;
  const height = message?.height;
  if (
    !(pixels instanceof Uint8Array) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_DIMENSION ||
    height > MAX_DIMENSION ||
    width * height > MAX_PIXELS ||
    pixels.byteLength !== width * height * 4
  ) {
    throw new Error("MASK: worker 位图尺寸非法");
  }
  try {
    if (message.pixelOrder === "bgra") {
      for (let offset = 0; offset < pixels.length; offset += 4) {
        const red = pixels[offset];
        pixels[offset] = pixels[offset + 2];
        pixels[offset + 2] = red;
      }
    } else if (message.pixelOrder !== "rgba") {
      throw new Error("MASK: 未知像素通道顺序");
    }
    if (!validBounds(message.bounds)) throw new Error("MASK: bounds 非法");
    const imageMasks = convertMasks(
      message.cssMasks,
      message.bounds,
      width,
      height,
      message.maskExpandPx,
    );
    applyMask(pixels, width, height, imageMasks);
    const maskMs = performance.now() - started;
    const ignoreRects = normalizeIgnoreRects(message.context?.ignoreRects, width, height);
    const resizeStarted = performance.now();
    const gray = grayFrame(pixels, width, height);
    const resizeMs = performance.now() - resizeStarted;

    const gateStarted = performance.now();
    let reason = null;
    if (gray.black) reason = "black";
    else if (!previous) reason = "initial";
    else if (context.force === true) reason = "forced";
    else if (context.criticalChange === true) reason = "critical";
    else if (context.semanticChange === true) reason = "semantic";
    else if (visualChange(gray.frame, previous, ignoreRects)) reason = "changed";
    else if (lastEmittedAt === undefined || started - lastEmittedAt >= HEARTBEAT_MS) reason = "heartbeat";
    const gateMs = performance.now() - gateStarted;

    if (reason === "black" || reason === null) {
      gray.frame.full.fill(0);
      gray.frame.thumb.fill(0);
      pixels.fill(0);
      return {
        emit: false,
        encode: false,
        reason: reason ?? "unchanged",
        metrics: {
          waitMs: Math.max(0, Number(message.waitMs) || 0),
          captureMs: Math.max(0, Number(message.captureMs) || 0),
          maskMs: Math.max(0, maskMs),
          resizeMs: Math.max(0, resizeMs),
          gateMs: Math.max(0, gateMs),
          encodeMs: 0,
        },
        maskRects: imageMasks,
        nextDelayMs: nextDelay(started),
      };
    }

    const encode = reason !== "heartbeat";
    let workerEncodeMs = 0;
    if (encode && message.nativeEncode === true) {
      const encodeStarted = performance.now();
      if (message.pixelOrder === "rgba") {
        nativePixels = pixels;
      } else {
        nativePixels = new Uint8Array(pixels.length);
        for (let offset = 0; offset < pixels.length; offset += 4) {
          nativePixels[offset] = pixels[offset + 2];
          nativePixels[offset + 1] = pixels[offset + 1];
          nativePixels[offset + 2] = pixels[offset];
          nativePixels[offset + 3] = pixels[offset + 3];
        }
      }
      workerEncodeMs = performance.now() - encodeStarted;
    }
    clearPrevious();
    previous = gray.frame;
    lastEmittedAt = started;
    if (encode) lastChangeAt = started;
    return {
      emit: true,
      encode,
      reason,
      bitmap: pixels,
      ...(nativePixels ? { nativeBitmap: nativePixels } : {}),
      thumbnail: gray.frame.thumb.slice(),
      maskRects: imageMasks,
      metrics: {
        waitMs: Math.max(0, Number(message.waitMs) || 0),
        captureMs: Math.max(0, Number(message.captureMs) || 0),
        maskMs: Math.max(0, maskMs),
        resizeMs: Math.max(0, resizeMs),
        gateMs: Math.max(0, gateMs),
        encodeMs: Math.max(0, workerEncodeMs),
      },
      nextDelayMs: nextDelay(started),
    };
  } catch (error) {
    if (pixels instanceof Uint8Array) pixels.fill(0);
    if (nativePixels instanceof Uint8Array && nativePixels !== pixels) nativePixels.fill(0);
    throw error;
  }
}

function errorCode(error) {
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("MASK")) return "MASK";
  if (message.startsWith("GEOMETRY")) return "GEOMETRY";
  return "WORKER_FAILED";
}

if (!parentPort) throw new Error("frameWorker requires parentPort");
parentPort.on("message", (message) => {
  if (message?.type === "reset") {
    resetState();
    parentPort.postMessage({ type: "reset", id: message.id });
    return;
  }
  if (message?.type !== "process") return;
  try {
    const response = processFrame(message);
    const transfer = [];
    if (response.bitmap) transfer.push(response.bitmap.buffer);
    if (response.nativeBitmap && response.nativeBitmap.buffer !== response.bitmap?.buffer) {
      transfer.push(response.nativeBitmap.buffer);
    }
    parentPort.postMessage({ type: "result", id: message.id, response }, transfer);
  } catch (error) {
    parentPort.postMessage({ type: "error", id: message.id, code: errorCode(error) });
  }
});
