import test from "node:test";
import assert from "node:assert/strict";
import { decodeQr } from "../core/qr-decode.mjs";
import { PNG } from "pngjs";

test("decodeQr: bytes no imagen -> null", () => {
  assert.equal(decodeQr(Buffer.from("no es una imagen"), "image/jpeg"), null);
});

test("decodeQr: imagen sin QR -> null", () => {
  const png = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = 255; png.data[i + 1] = 255; png.data[i + 2] = 255; png.data[i + 3] = 255;
  }
  const bytes = PNG.sync.write(png);
  assert.equal(decodeQr(bytes, "image/png"), null);
});