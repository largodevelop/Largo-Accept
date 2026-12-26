"use strict";
// Проверка поиска кнопки: node scripts/test-detector.js
// Кадр рисуем по стилям игры (popup_accept_match) в разных размерах, с шумом и другой яркостью.
const assert = require("assert");
const { findAcceptButton, FRAME_H, STRIP } = require("../electron/detector");

const W = STRIP.width, H = Math.round(FRAME_H * (STRIP.bottom - STRIP.top));
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t);

function scene(back, paint) {
  const data = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c = back(x, y);
    c = paint ? paint(x, y, c) : c;
    const i = (y * W + x) * 4;
    data[i] = c[2]; data[i + 1] = c[1]; data[i + 2] = c[0];
  }
  return { data, width: W, height: H };
}
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
const rock = (noise = 6) => () => { const n = rnd() * noise; return [18 + n, 19 + n, 21 + n].map(clamp); };
const grass = (x, y) => { const n = 30 * Math.sin(x / 9) * Math.cos(y / 7) + rnd() * 25; return [50 + n, 85 + n, 35 + n].map(clamp); };

/** Кнопка «Принять»: середина на высоте cy, k — масштаб окна, from — цвет центра */
function accept(cy, k = 1, from = [0x45, 0x71, 0x5b], light = 1, shift = 0) {
  const bw = 160 * k, bh = 32 * k, x0 = (W - bw) / 2 + shift, y0 = cy - bh / 2;
  return (x, y, under) => {
    if (x < x0 || x >= x0 + bw || y < y0 || y >= y0 + bh) return under;
    const u = (x + 0.5 - x0) / bw, v = (y + 0.5 - y0) / bh;
    if (Math.abs(u - 0.5) < 0.22 && Math.abs(v - 0.5) < 0.25 && Math.floor(x / 3) % 2) return [235, 235, 235];
    const t = Math.min(1, Math.hypot((u - 0.5) / 0.65, (v - 0.4) / 0.75));
    const alpha = 1 - t * (1 - 0x55 / 255);
    return mix(under, mix(from, [0x1a, 0x42, 0x3e], t), alpha).map((c) => clamp(c * light + rnd() * 3));
  };
}
/** Обычная зелёная кнопка другого окна: ровная по ширине */
const flat = (cy, top, bottom, bw = 160, bh = 30) => (x, y, under) => {
  const x0 = (W - bw) / 2, y0 = cy - bh / 2;
  if (x < x0 || x >= x0 + bw || y < y0 || y >= y0 + bh) return under;
  return mix(top, bottom, (y - y0) / bh);
};

let n = 0;
const yes = (name, frame, cy) => {
  const f = findAcceptButton(frame);
  assert(f, `не нашёл: ${name}`);
  assert(Math.abs(f.cy - cy) <= 5, `${name}: не там, ${f.cy} вместо ${cy}`);
  n++;
  return f.score;
};
const no = (name, frame) => { const f = findAcceptButton(frame); assert(!f, `лишнее: ${name}, сходство ${f && f.score.toFixed(2)}`); n++; };

const scores = [];
for (const cy of [90, 150, 210, 290]) for (const k of [1, 0.9, 0.8, 0.75]) scores.push(yes(`высота ${cy}, масштаб ${k}`, scene(rock(), accept(cy, k)), cy));
scores.push(yes("под курсором", scene(rock(), accept(170, 1, [0x48, 0xd0, 0x7d])), 170));
for (const light of [0.65, 0.8, 1.3, 1.6]) scores.push(yes(`яркость ${light}`, scene(rock(), accept(170, 1, undefined, light)), 170));
scores.push(yes("шумный фон", scene(rock(26), accept(170)), 170));
scores.push(yes("сдвиг на точку", scene(rock(), accept(170, 1, undefined, 1, 1)), 170));

no("пустое окно", scene(rock()));
no("трава", scene(grass));
for (const cy of [90, 170, 250]) {
  no("зелёная кнопка окна", scene(rock(), flat(cy, [3, 56, 10], [61, 155, 61])));
  no("зелёная кнопка под курсором", scene(rock(), flat(cy, [8, 92, 19], [73, 163, 73])));
  no("тёмно-зелёная", scene(rock(), flat(cy, [42, 72, 31], [34, 99, 38], 150, 24)));
  no("синяя", scene(rock(), flat(cy, [17, 43, 58], [30, 93, 129])));
  no("серая", scene(rock(), flat(cy, [55, 61, 69], [77, 88, 96])));
}
no("красная", scene(rock(), accept(170, 1, [0xb0, 0x30, 0x30])));
no("бирюзовая вода", scene(rock(), accept(170, 1, [0x20, 0x71, 0x90])));
no("кнопка не по центру", scene(rock(), accept(170, 1, undefined, 1, 40)));
const t0 = process.hrtime.bigint();
for (let i = 0; i < 50; i++) findAcceptButton(scene(grass));
console.log(`OK, сцен: ${n}; сходство от ${Math.min(...scores).toFixed(2)}; кадр ${(Number(process.hrtime.bigint() - t0) / 5e7).toFixed(1)} мс вместе с отрисовкой`);
