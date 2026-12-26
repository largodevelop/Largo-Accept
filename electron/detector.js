"use strict";

/**
 * Поиск кнопки «Принять» в кадре. Чистая функция, без Electron и WinAPI.
 *
 * Вид кнопки взят из файлов Dota 2 (panorama/styles/popups/popup_accept_match, декабрь 2026):
 *   320×64 при высоте экрана 1080, по центру экрана;
 *   круговой градиент от #45715b к почти прозрачному #1a423e, под курсором центр становится #48d07d.
 * Поэтому ищем не «зелёное пятно», а именно эту картинку: насколько зелёное пятно по форме похоже на кнопку.
 * Яркость и гамма монитора на форму не влияют. Белые буквы не учитываются, язык игры не важен.
 *
 * Кадр: полоса по центру окна Dota, приведённая к высоте окна 540 (см. STRIP), { data: BGRA, width, height }.
 */

const FRAME_H = 540; // к такой высоте приводим окно
const STRIP = { width: 230, top: 0.22, bottom: 0.88 }; // ширина в точках кадра, верх и низ в долях окна
const SCALES = [1, 0.9, 0.8, 0.72]; // на узких экранах Dota рисует окно мельче
const MIN_SCORE = 0.8; // сходство по форме, 1 — точно она
const MIN_GREEN = 12; // насколько середина кнопки зеленее красного
const MAX_BLUE_GAP = 0.74; // (G − B) / (G − R): у «Принять» 0,5, у остальных зелёных кнопок и травы от 0,87
const PAD = 12; // поле вокруг кнопки: там зелёного быть не должно

function makeTemplate(scale) {
  const bw = Math.round(160 * scale);
  const bh = Math.round(32 * scale);
  const pad = Math.round(PAD * scale);
  const w = bw + pad * 2;
  const h = bh + pad * 2;
  const v = new Float32Array(w * h);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const dx = ((x + 0.5) / bw - 0.5) / 0.65;
      const dy = ((y + 0.5) / bh - 0.4) / 0.75;
      const t = Math.min(1, Math.hypot(dx, dy));
      // «зелёность» (G − R): центр 44, край 40, и край почти прозрачный
      v[(y + pad) * w + x + pad] = (44 * (1 - t) + 40 * t) * (1 - t * (1 - 0x55 / 255));
    }
  }
  return { w, h, v, pad, bw, bh };
}

/**
 * Отличие от обычных зелёных кнопок Dota: у них цвет ровный по ширине и светлее книзу,
 * а «Принять» гаснет и к бокам, и к низу.
 */
function fades(green, skip, W, x0, y0, t) {
  const mean = (u0, u1, v0, v1) => {
    let sum = 0, n = 0;
    for (let y = Math.round(t.bh * v0); y < t.bh * v1; y++) {
      for (let x = Math.round(t.bw * u0); x < t.bw * u1; x++) {
        for (const side of [x, t.bw - 1 - x]) {
          const p = (y0 + t.pad + y) * W + x0 + t.pad + side;
          if (!skip[p]) { sum += green[p]; n++; }
        }
      }
    }
    return n ? sum / n : 0;
  };
  const middle = mean(0.16, 0.26, 0.3, 0.6);
  return mean(0.02, 0.09, 0.3, 0.6) < middle * 0.86 && mean(0.16, 0.26, 0.85, 0.96) < middle * 0.92;
}

const TEMPLATES = SCALES.map(makeTemplate);

/** @returns {{score:number, cy:number, scale:number}|null} cy — середина кнопки в точках кадра */
function findAcceptButton(frame) {
  const { data, width: W, height: H } = frame;
  const green = new Float32Array(W * H);
  const skip = new Uint8Array(W * H);
  for (let p = 0, i = 0; p < green.length; p++, i += 4) {
    const b = data[i], g = data[i + 1], r = data[i + 2];
    green[p] = Math.max(-20, Math.min(140, g - r));
    // буквы и их сглаженные края: светлое без цвета
    if (Math.min(r, g, b) > 120) skip[p] = 1;
    // синего заметно больше зелёного — это не кнопка (вода, интерфейс)
    else if (b > g + 6) green[p] = -20;
  }

  let best = null;
  TEMPLATES.forEach((t, k) => {
    const x0 = Math.round((W - t.w) / 2);
    if (x0 < 0) return;
    const probes = [-0.36, -0.28, 0.28, 0.36].map((f) => Math.round(W / 2 + t.bw * f));
    for (let y0 = 0; y0 + t.h <= H; y0++) {
      // дешёвая проверка по бокам от надписи, до полного сравнения доходит единицы строк
      const mid = (y0 + t.pad + Math.round(t.bh * 0.4)) * W;
      if (probes.filter((x) => skip[mid + x] || green[mid + x] >= MIN_GREEN * 0.6).length < 3) continue;

      let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, core = 0, coreBlue = 0, coreN = 0;
      for (let y = 0; y < t.h; y++) {
        const row = (y0 + y) * W + x0;
        for (let x = 0; x < t.w; x++) {
          if (skip[row + x]) continue;
          const a = green[row + x], b = t.v[y * t.w + x];
          n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
          if (b > 30) { core += a; coreBlue += data[(row + x) * 4 + 1] - data[(row + x) * 4]; coreN++; }
        }
      }
      if (n < t.w * t.h * 0.6 || coreN < 40 || core / coreN < MIN_GREEN) continue;
      if (coreBlue / core > MAX_BLUE_GAP) continue;
      const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
      if (va <= 0 || vb <= 0) continue;
      const score = (sab - (sa * sb) / n) / Math.sqrt(va * vb);
      if (score >= MIN_SCORE && (!best || score > best.score) && fades(green, skip, W, x0, y0, t)) best = { score, cy: y0 + t.h / 2, scale: SCALES[k] };
    }
  });
  return best;
}

module.exports = { findAcceptButton, FRAME_H, STRIP, MIN_SCORE };
