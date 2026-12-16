// Erzeugt assets/icon.ico (16, 32, 48, 256 px) aus assets/icon.png.
// Aufruf: npm run icon
import { writeFile } from "node:fs/promises";
import pngToIco from "png-to-ico";
import sharp from "sharp";

const SIZES = [16, 32, 48, 256];
const SOURCE = "assets/icon.png";
const TARGET = "assets/icon.ico";

const pngs = await Promise.all(
  SIZES.map((size) =>
    sharp(SOURCE)
      .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer(),
  ),
);

const ico = await pngToIco(pngs);
await writeFile(TARGET, ico);
console.log(`${TARGET} geschrieben (${SIZES.join(", ")} px)`);
