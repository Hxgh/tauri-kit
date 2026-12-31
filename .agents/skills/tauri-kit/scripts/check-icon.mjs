import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

export const EXPECTED_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngRgba(buf, label = "PNG") {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error(`${label}: invalid PNG signature`);
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idats = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`${label}: truncated PNG chunk ${type}`);
    }
    const chunk = buf.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (len !== 13) throw new Error(`${label}: invalid IHDR length ${len}`);
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === "IDAT") {
      idats.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    pos = dataEnd + 4;
  }
  if (!width || !height) throw new Error(`${label}: missing IHDR`);
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`${label}: unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }
  if (interlace !== 0) {
    throw new Error(`${label}: interlaced PNG is not supported`);
  }
  if (!idats.length) throw new Error(`${label}: missing IDAT`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idats));
  const expected = height * (1 + stride);
  if (raw.length !== expected) {
    throw new Error(`${label}: unexpected decoded length ${raw.length} (expected ${expected})`);
  }
  const pixels = Buffer.allocUnsafe(width * height * 4);
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride);
    const filter = raw[rowStart];
    for (let i = 0; i < stride; i++) {
      const x = raw[rowStart + 1 + i];
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let val;
      if (filter === 0) val = x;
      else if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`${label}: unsupported PNG filter ${filter}`);
      cur[i] = val;
    }
    const outRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const src = x * bpp;
      const dst = outRow + x * 4;
      pixels[dst] = cur[src];
      pixels[dst + 1] = cur[src + 1];
      pixels[dst + 2] = cur[src + 2];
      pixels[dst + 3] = bpp === 4 ? cur[src + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width, height, colorType, bitDepth, pixels };
}

function alphaAt(img, x, y) {
  return img.pixels[(y * img.width + x) * 4 + 3];
}

export function inspectFullPlatePng(pngBuf, label = "icon") {
  const img = decodePngRgba(pngBuf, label);
  const { width: w, height: h } = img;
  const corners = [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ];
  for (const [x, y] of corners) {
    if (alphaAt(img, x, y) !== 0) {
      throw new Error(`${label}: corner (${x},${y}) must be transparent for rounded plate`);
    }
  }
  const midX = Math.floor(w / 2);
  const midY = Math.floor(h / 2);
  const edges = [
    [midX, 0],
    [midX, h - 1],
    [0, midY],
    [w - 1, midY],
  ];
  for (const [x, y] of edges) {
    if (alphaAt(img, x, y) < 250) {
      throw new Error(`${label}: edge midpoint (${x},${y}) alpha=${alphaAt(img, x, y)} < 250 (plate does not fill canvas)`);
    }
  }
  return img;
}

export function inspectTrayPng(pngBuf, label = "tray") {
  const img = decodePngRgba(pngBuf, label);
  if (img.width !== 36 || img.height !== 36 || img.colorType !== 6) {
    throw new Error(`${label}: expected 36x36 8-bit RGBA tray template, got ${img.width}x${img.height} colorType=${img.colorType}`);
  }
  for (const [x, y] of [[0, 0], [35, 0], [0, 35], [35, 35]]) {
    if (alphaAt(img, x, y) !== 0) {
      throw new Error(`${label}: corner (${x},${y}) must be transparent`);
    }
  }
  let minX = 36, minY = 36, maxX = -1, maxY = -1;
  for (let y = 0; y < 36; y++) {
    for (let x = 0; x < 36; x++) {
      const off = (y * 36 + x) * 4;
      const a = img.pixels[off + 3];
      if (a > 0) {
        if (img.pixels[off] !== 0 || img.pixels[off + 1] !== 0 || img.pixels[off + 2] !== 0) {
          throw new Error(`${label}: pixel (${x},${y}) must be pure black #000000 in monochrome template`);
        }
        if (a > 16) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error(`${label}: empty tray template`);
  }
  const spanW = maxX - minX + 1;
  const spanH = maxY - minY + 1;
  const maxSpan = Math.max(spanW, spanH) / 36;
  if (maxSpan < 0.65 || maxSpan > 0.85) {
    throw new Error(`${label}: optical span ${spanW}x${spanH} (${Math.round(maxSpan * 100)}%) outside 65%-85% target`);
  }
  return { width: 36, height: 36, spanW, spanH };
}

export function inspectOpaqueSquarePng(pngBuf, label = "ios") {
  const img = decodePngRgba(pngBuf, label);
  if (img.width !== img.height) {
    throw new Error(`${label}: expected square PNG, got ${img.width}x${img.height}`);
  }
  const w = img.width;
  const mid = Math.floor(w / 2);
  const points = [
    [0, 0],
    [w - 1, 0],
    [0, w - 1],
    [w - 1, w - 1],
    [mid, 0],
    [mid, w - 1],
    [0, mid],
    [w - 1, mid],
  ];
  for (const [x, y] of points) {
    if (alphaAt(img, x, y) !== 255) {
      throw new Error(`${label}: pixel (${x},${y}) alpha=${alphaAt(img, x, y)} != 255 (must be fully opaque square)`);
    }
  }
  return { width: w, height: w };
}

export function inspectIcoBuffer(buf, expectedSizes = EXPECTED_ICO_SIZES, options = {}) {
  const requireFullPlate = options.requireFullPlate !== false;
  if (!Buffer.isBuffer(buf) || buf.length < 6) {
    throw new Error("Invalid ICO: file shorter than 6-byte header");
  }
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1) {
    throw new Error(`Invalid ICO header: reserved=${reserved}, type=${type} (expected 0, 1)`);
  }
  const dirEnd = 6 + count * 16;
  if (count === 0 || dirEnd > buf.length) {
    throw new Error(`Invalid ICO directory: count=${count}, fileLength=${buf.length}`);
  }
  if (count !== expectedSizes.length) {
    throw new Error(`Expected ${expectedSizes.length} ICO frames (${expectedSizes.join("/")}), got ${count}`);
  }

  const frames = [];
  const ranges = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const rawW = buf[off];
    const rawH = buf[off + 1];
    const w = rawW === 0 ? 256 : rawW;
    const h = rawH === 0 ? 256 : rawH;
    const expected = expectedSizes[i];
    if (w !== h || w !== expected) {
      throw new Error(`Frame #${i} size mismatch: expected ${expected}x${expected}, got ${w}x${h}`);
    }
    if (expected === 256 && (rawW !== 0 || rawH !== 0)) {
      throw new Error(`Frame #${i} (256x256) must encode width=0, height=0 in ICO directory`);
    }
    const bytesInRes = buf.readUInt32LE(off + 8);
    const imageOffset = buf.readUInt32LE(off + 12);
    if (bytesInRes === 0) {
      throw new Error(`Frame #${i} (${expected}x${expected}) has zero payload length`);
    }
    if (imageOffset < dirEnd || imageOffset + bytesInRes > buf.length) {
      throw new Error(
        `Frame #${i} (${expected}x${expected}) payload out of bounds: offset=${imageOffset}, len=${bytesInRes}, fileLength=${buf.length}`
      );
    }
    ranges.push({ start: imageOffset, end: imageOffset + bytesInRes, size: expected });

    const payload = buf.subarray(imageOffset, imageOffset + bytesInRes);
    let format;
    let bitDepth;
    if (payload.length >= 29 && payload.subarray(0, 8).equals(PNG_MAGIC)) {
      const chunkType = payload.subarray(12, 16).toString("ascii");
      if (chunkType !== "IHDR") {
        throw new Error(`Frame #${i} (${expected}x${expected}) PNG missing IHDR`);
      }
      const pngW = payload.readUInt32BE(16);
      const pngH = payload.readUInt32BE(20);
      const pngDepth = payload[24];
      const colorType = payload[25];
      if (pngW !== expected || pngH !== expected) {
        throw new Error(`Frame #${i} PNG dimension mismatch: expected ${expected}x${expected}, got ${pngW}x${pngH}`);
      }
      if (colorType !== 6 || pngDepth !== 8) {
        throw new Error(
          `Frame #${i} (${expected}x${expected}) PNG must be 8-bit RGBA (colorType=6, bitDepth=8), got colorType=${colorType}, bitDepth=${pngDepth}`
        );
      }
      if (requireFullPlate && expected === 256) {
        inspectFullPlatePng(payload, `Frame #${i} (256x256)`);
      }
      format = "PNG";
      bitDepth = 32;
    } else {
      if (payload.length < 40) {
        throw new Error(`Frame #${i} (${expected}x${expected}) DIB header shorter than 40 bytes`);
      }
      const headerSize = payload.readUInt32LE(0);
      const biWidth = payload.readInt32LE(4);
      const biHeight = payload.readInt32LE(8);
      const biPlanes = payload.readUInt16LE(12);
      const biBitCount = payload.readUInt16LE(14);
      if (headerSize < 40 || headerSize > payload.length) {
        throw new Error(`Frame #${i} (${expected}x${expected}) invalid DIB headerSize=${headerSize}`);
      }
      if (biWidth !== expected || biHeight !== expected * 2) {
        throw new Error(
          `Frame #${i} DIB dimension mismatch: expected ${expected}x${expected * 2}, got ${biWidth}x${biHeight}`
        );
      }
      if (biPlanes !== 1 || biBitCount !== 32) {
        throw new Error(
          `Frame #${i} (${expected}x${expected}) DIB must be 32-bit (planes=1, bpp=32), got planes=${biPlanes}, bpp=${biBitCount}`
        );
      }
      const pixelBytes = expected * expected * 4;
      if (headerSize + pixelBytes > payload.length) {
        throw new Error(
          `Frame #${i} (${expected}x${expected}) DIB pixel buffer truncated`
        );
      }
      let hasVisible = false;
      for (let p = headerSize + 3; p < headerSize + pixelBytes; p += 4) {
        if (payload[p] > 0) { hasVisible = true; break; }
      }
      if (!hasVisible) {
        throw new Error(`Frame #${i} (${expected}x${expected}) DIB frame is completely transparent`);
      }
      format = "DIB";
      bitDepth = biBitCount;
    }

    frames.push({ size: expected, format, bitDepth, bytes: bytesInRes, offset: imageOffset });
  }

  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) {
      throw new Error(
        `Overlapping ICO frame payloads between ${ranges[i - 1].size}x${ranges[i - 1].size} and ${ranges[i].size}x${ranges[i].size}`
      );
    }
  }

  return frames;
}

function readRegularFile(filePath, label) {
  const info = lstatSync(filePath, { throwIfNoEntry: false });
  if (!info || !info.isFile()) {
    throw new Error(`${label} file not found or not a regular file: ${filePath}`);
  }
  return readFileSync(filePath);
}

export function validateIcoFile(filePath, expectedSizes = EXPECTED_ICO_SIZES, options = {}) {
  return inspectIcoBuffer(readRegularFile(filePath, "ICO"), expectedSizes, options);
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const icoTargets = [];
  const trayTargets = [];
  const iosTargets = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tray" && i + 1 < args.length) {
      trayTargets.push(args[++i]);
    } else if (args[i] === "--ios" && i + 1 < args.length) {
      iosTargets.push(args[++i]);
    } else if (args[i].startsWith("--")) {
      console.error(`Unknown or incomplete option: ${args[i]}`);
      process.exit(1);
    } else {
      icoTargets.push(args[i]);
    }
  }
  if (!icoTargets.length && !trayTargets.length && !iosTargets.length) {
    console.error("Usage: node check-icon.mjs <icon.ico> [...] [--tray <tray.png>] [--ios <icon.png>]");
    process.exit(1);
  }
  let failed = false;
  for (const target of icoTargets) {
    try {
      const frames = validateIcoFile(target);
      const summary = frames.map(f => `${f.size}x${f.size}:${f.format}${f.bitDepth}`).join(" ");
      console.log(`OK ${target} [${summary}]`);
    } catch (err) {
      console.error(`FAIL ${target}: ${err.message}`);
      failed = true;
    }
  }
  for (const target of trayTargets) {
    try {
      const res = inspectTrayPng(readRegularFile(target, "Tray PNG"), target);
      console.log(`OK ${target} [tray ${res.width}x${res.height} span=${res.spanW}x${res.spanH}]`);
    } catch (err) {
      console.error(`FAIL ${target}: ${err.message}`);
      failed = true;
    }
  }
  for (const target of iosTargets) {
    try {
      const res = inspectOpaqueSquarePng(readRegularFile(target, "iOS PNG"), target);
      console.log(`OK ${target} [ios ${res.width}x${res.height} opaque]`);
    } catch (err) {
      console.error(`FAIL ${target}: ${err.message}`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
}
