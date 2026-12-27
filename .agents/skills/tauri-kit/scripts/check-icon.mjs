import { lstatSync, readFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const EXPECTED_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function inspectIcoBuffer(buf, expectedSizes = EXPECTED_ICO_SIZES) {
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

export function validateIcoFile(filePath, expectedSizes = EXPECTED_ICO_SIZES) {
  const info = lstatSync(filePath, { throwIfNoEntry: false });
  if (!info || !info.isFile()) {
    throw new Error(`ICO file not found or not a regular file: ${filePath}`);
  }
  return inspectIcoBuffer(readFileSync(filePath), expectedSizes);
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
  const targets = process.argv.slice(2);
  if (!targets.length) {
    console.error("Usage: node check-icon.mjs <icon.ico> [...]");
    process.exit(1);
  }
  let failed = false;
  for (const target of targets) {
    try {
      const frames = validateIcoFile(target);
      const summary = frames.map(f => `${f.size}x${f.size}:${f.format}${f.bitDepth}`).join(" ");
      console.log(`OK ${target} [${summary}]`);
    } catch (err) {
      console.error(`FAIL ${target}: ${err.message}`);
      failed = true;
    }
  }
  if (failed) process.exit(1);
}
