import zlib from 'node:zlib';
import { nativeImage, type NativeImage } from 'electron';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodeRgbaToPng(width: number, height: number, rgba: Buffer): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type: None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIconRgba(size: number, monochromeTemplate: boolean): Buffer {
  const buf = Buffer.alloc(size * size * 4);

  const setPixel = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const offset = (y * size + x) * 4;
    buf[offset] = r;
    buf[offset + 1] = g;
    buf[offset + 2] = b;
    buf[offset + 3] = a;
  };

  const margin = Math.round(size * 0.09);
  const max = size - 1 - margin;
  const borderWidth = size >= 32 ? 2 : 1;

  for (let y = margin; y <= max; y += 1) {
    for (let x = margin; x <= max; x += 1) {
      const dx = Math.min(x - margin, max - x);
      const dy = Math.min(y - margin, max - y);
      if (dx + dy < borderWidth) continue; // rounded corners

      const isBorder =
        x < margin + borderWidth ||
        x > max - borderWidth ||
        y < margin + borderWidth ||
        y > max - borderWidth;

      if (monochromeTemplate) {
        if (isBorder) {
          setPixel(x, y, 0, 0, 0, 235);
        }
      } else if (isBorder) {
        setPixel(x, y, 56, 189, 248, 255);
      } else {
        setPixel(x, y, 15, 23, 42, 255);
      }
    }
  }

  // Play triangle inside the badge
  const left = Math.round(size * 0.34);
  const right = Math.round(size * 0.72);
  const top = Math.round(size * 0.25);
  const bottom = Math.round(size * 0.75);
  const midY = (top + bottom) / 2;

  for (let x = left; x <= right; x += 1) {
    const progress = (x - left) / Math.max(1, right - left);
    const halfHeight = ((bottom - top) / 2) * (1 - progress);
    const yStart = Math.round(midY - halfHeight);
    const yEnd = Math.round(midY + halfHeight);
    for (let y = yStart; y <= yEnd; y += 1) {
      if (monochromeTemplate) {
        setPixel(x, y, 0, 0, 0, 245);
      } else {
        setPixel(x, y, 52, 211, 153, 255);
      }
    }
  }

  return buf;
}

// Generates a crisp cross-platform 32x32 (@2x Retina -> 16x16 logical) PNG tray/menu-bar icon.
// On macOS, uses a template image so the menu bar automatically adapts to Light & Dark mode.
export function createTrayIcon(): NativeImage {
  const isMac = process.platform === 'darwin';
  const size = 32;
  const png = encodeRgbaToPng(size, size, renderIconRgba(size, isMac));
  const image = nativeImage.createFromBuffer(png, { scaleFactor: 2 });
  if (isMac) {
    image.setTemplateImage(true);
  }
  return image;
}
