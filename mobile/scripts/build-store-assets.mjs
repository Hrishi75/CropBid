// Draws the app icons, splash image and Play Store graphics from the one logo
// mark (client/public/favicon.svg, components/marks MarkArc), so a change to
// the mark is one edit here rather than seven hand-exported files.
//
//   node scripts/build-store-assets.mjs      (from mobile/, after `npm ci` in server/)
//
// sharp comes from server/, which already depends on it.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const sharp = createRequire(path.join(here, '../../server/package.json'))('sharp');
const assets = path.join(here, '../assets');
const store = path.join(here, '../store');
mkdirSync(store, { recursive: true });

const FOREST = '#1f2d18';
const PAPER = '#f4f1ea';
const EMBER = '#c8602b';

// The mark, centred on (cx, cy). It is drawn in a 40-unit box and spans 1-39
// across and 4.6-34 down, so its true middle is (20, 19.3).
const mark = (cx, cy, scale, ink, dot) => `
  <g transform="translate(${cx} ${cy}) scale(${scale}) translate(-20 -19.3)">
    <path d="M5 30C5 17 10 8 20 8s15 9 15 22" fill="none" stroke="${ink}" stroke-width="4.4" stroke-linecap="round"/>
    <circle cx="5" cy="30" r="4" fill="${ink}"/>
    <circle cx="35" cy="30" r="4" fill="${ink}"/>
    <circle cx="20" cy="8" r="3.4" fill="${dot}"/>
  </g>`;

const svg = (w, h, body, bg) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `${bg ? `<rect width="${w}" height="${h}" fill="${bg}"/>` : ''}${body}</svg>`,
  );

const write = (buf, file, opaque) => {
  const img = sharp(buf);
  return (opaque ? img.flatten({ background: FOREST }).removeAlpha() : img).png().toFile(file);
};

// Full-bleed, no rounded corners: iOS and Google Play each cut their own.
await write(svg(1024, 1024, mark(512, 512, 17, PAPER, EMBER), FOREST), `${assets}/icon.png`, true);
// Adaptive icon: Android masks it and only the middle 66 of 108 is always
// shown. 38 units at 13.5 is 513 of 1024, inside the 626 safe circle.
await write(svg(1024, 1024, mark(512, 512, 13.5, PAPER, EMBER)), `${assets}/android-icon-foreground.png`);
// Themed icon: Android tints it, so only the shape matters.
await write(svg(1024, 1024, mark(512, 512, 13.5, '#ffffff', '#ffffff')), `${assets}/android-icon-monochrome.png`);
// The small icon beside a notification. Android draws only its shape, in white,
// so it has to be one colour on a clear background or it shows as a blob.
await write(svg(96, 96, mark(48, 48, 2.1, '#ffffff', '#ffffff')), `${assets}/notification-icon.png`);
// Android 12+ crops the splash image to a circle too.
await write(svg(1024, 1024, mark(512, 512, 14, FOREST, EMBER)), `${assets}/splash-icon.png`);
await write(svg(96, 96, mark(48, 48, 1.75, PAPER, EMBER), FOREST), `${assets}/favicon.png`, true);

// Google Play: 512x512 32-bit PNG icon, 1024x500 feature graphic with no alpha.
await sharp(svg(512, 512, mark(256, 256, 8.5, PAPER, EMBER), FOREST)).ensureAlpha().png().toFile(`${store}/play-icon-512.png`);
const text = (y, size, fill, weight, words) =>
  `<text x="430" y="${y}" font-family="Helvetica Neue, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}">${words}</text>`;
await write(
  svg(
    1024,
    500,
    mark(245, 250, 6.6, PAPER, EMBER) +
      text(238, 92, PAPER, 700, 'CropBid') +
      text(300, 34, '#8ba869', 500, 'Crops and fresh produce,') +
      text(344, 34, '#8ba869', 500, 'priced to the mandi'),
    FOREST,
  ),
  `${store}/play-feature-1024x500.png`,
  true,
);
