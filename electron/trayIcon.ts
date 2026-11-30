import { nativeImage, type NativeImage } from 'electron';

// Creates a crisp 16x16 BGRA tray icon (teal terminal/play badge) with zero external file dependencies.
export function createTrayIcon(): NativeImage {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);

  const setPixel = (x: number, y: number, r: number, g: number, b: number, a: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const offset = (y * size + x) * 4;
    // Electron nativeImage.createFromBitmap expects BGRA on Windows.
    buf[offset] = b;
    buf[offset + 1] = g;
    buf[offset + 2] = r;
    buf[offset + 3] = a;
  };

  for (let y = 1; y <= 14; y += 1) {
    for (let x = 1; x <= 14; x += 1) {
      const isCorner =
        (x === 1 || x === 14) && (y === 1 || y === 14);
      if (isCorner) continue;
      // Rich dark slate badge with cyan border
      const isBorder = x === 1 || x === 14 || y === 1 || y === 14;
      if (isBorder) {
        setPixel(x, y, 56, 189, 248, 255);
      } else {
        setPixel(x, y, 15, 23, 42, 255);
      }
    }
  }

  // Draw a bright cyan/emerald play triangle inside
  const triangle: Array<[number, number]> = [
    [5, 4], [5, 5], [5, 6], [5, 7], [5, 8], [5, 9], [5, 10], [5, 11],
    [6, 5], [6, 6], [6, 7], [6, 8], [6, 9], [6, 10],
    [7, 5], [7, 6], [7, 7], [7, 8], [7, 9], [7, 10],
    [8, 6], [8, 7], [8, 8], [8, 9],
    [9, 6], [9, 7], [9, 8], [9, 9],
    [10, 7], [10, 8],
    [11, 7], [11, 8],
  ];
  for (const [x, y] of triangle) {
    setPixel(x, y, 52, 211, 153, 255);
  }

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}
