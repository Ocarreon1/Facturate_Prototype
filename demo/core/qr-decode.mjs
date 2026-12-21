import jsQR from "jsqr";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

export function decodeQr(bytes, mime = "image/jpeg") {
  try {
    const buf = Buffer.from(bytes);
    let rgba, width, height;
    if (String(mime || "").toLowerCase().includes("png")) {
      const png = PNG.sync.read(buf);
      rgba = png.data; width = png.width; height = png.height;
    } else {
      const j = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
      rgba = j.data; width = j.width; height = j.height;
    }
    const code = jsQR(rgba, width, height);
    return code && code.data ? String(code.data) : null;
  } catch {
    return null;
  }
}