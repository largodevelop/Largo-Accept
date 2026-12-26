"use strict";

// Тонкая обёртка над WinAPI через koffi: найти окно Dota, снять полосу по центру, нажать клавишу.
// Все координаты — физические пиксели экрана.

const koffi = require("koffi");
const { FRAME_H, STRIP } = require("./detector");

const user32 = koffi.load("user32.dll");
const gdi32 = koffi.load("gdi32.dll");
const kernel32 = koffi.load("kernel32.dll");

koffi.struct("RECT", { left: "int32", top: "int32", right: "int32", bottom: "int32" });
koffi.struct("POINT", { x: "int32", y: "int32" });
koffi.struct("BITMAPINFOHEADER", {
  biSize: "uint32", biWidth: "int32", biHeight: "int32", biPlanes: "uint16", biBitCount: "uint16", biCompression: "uint32",
  biSizeImage: "uint32", biXPelsPerMeter: "int32", biYPelsPerMeter: "int32", biClrUsed: "uint32", biClrImportant: "uint32",
});
const KEYBDINPUT = koffi.struct("KEYBDINPUT", { wVk: "uint16", wScan: "uint16", dwFlags: "uint32", time: "uint32", dwExtraInfo: "uintptr_t" });
// в WinAPI здесь объединение с MOUSEINPUT, он на 8 байт длиннее
const INPUT = koffi.struct("INPUT", { type: "uint32", ki: KEYBDINPUT, pad: koffi.array("uint8", 8) });

const FindWindowW = user32.func("intptr_t __stdcall FindWindowW(str16 cls, str16 title)");
const GetForegroundWindow = user32.func("intptr_t __stdcall GetForegroundWindow()");
const SetForegroundWindow = user32.func("bool __stdcall SetForegroundWindow(intptr_t h)");
const BringWindowToTop = user32.func("bool __stdcall BringWindowToTop(intptr_t h)");
const GetWindowThreadProcessId = user32.func("uint32 __stdcall GetWindowThreadProcessId(intptr_t h, void* pid)");
const AttachThreadInput = user32.func("bool __stdcall AttachThreadInput(uint32 a, uint32 b, bool attach)");
const GetCurrentThreadId = kernel32.func("uint32 __stdcall GetCurrentThreadId()");
const IsWindow = user32.func("bool __stdcall IsWindow(intptr_t h)");
const IsIconic = user32.func("bool __stdcall IsIconic(intptr_t h)");
const GetClientRect = user32.func("bool __stdcall GetClientRect(intptr_t h, _Out_ RECT* r)");
const ClientToScreen = user32.func("bool __stdcall ClientToScreen(intptr_t h, _Inout_ POINT* p)");
const SendInput = user32.func("uint32 __stdcall SendInput(uint32 n, INPUT* inputs, int size)");
const GetAsyncKeyState = user32.func("int16 __stdcall GetAsyncKeyState(int vk)");
const GetDC = user32.func("intptr_t __stdcall GetDC(intptr_t h)");
const ReleaseDC = user32.func("int __stdcall ReleaseDC(intptr_t h, intptr_t dc)");
const PrintWindow = user32.func("bool __stdcall PrintWindow(intptr_t h, intptr_t dc, uint32 flags)");
const CreateCompatibleDC = gdi32.func("intptr_t __stdcall CreateCompatibleDC(intptr_t dc)");
const CreateCompatibleBitmap = gdi32.func("intptr_t __stdcall CreateCompatibleBitmap(intptr_t dc, int w, int h)");
const SelectObject = gdi32.func("intptr_t __stdcall SelectObject(intptr_t dc, intptr_t obj)");
const DeleteObject = gdi32.func("bool __stdcall DeleteObject(intptr_t obj)");
const DeleteDC = gdi32.func("bool __stdcall DeleteDC(intptr_t dc)");
const SetStretchBltMode = gdi32.func("int __stdcall SetStretchBltMode(intptr_t dc, int mode)");
const StretchBlt = gdi32.func("bool __stdcall StretchBlt(intptr_t dst, int x, int y, int w, int h, intptr_t src, int sx, int sy, int sw, int sh, uint32 rop)");
const GetDIBits = gdi32.func("int __stdcall GetDIBits(intptr_t dc, intptr_t bmp, uint32 start, uint32 lines, void* bits, _Inout_ BITMAPINFOHEADER* info, uint32 usage)");

const HALFTONE = 4;
const SRCCOPY = 0x00cc0020;
const PW_CLIENTONLY_FULL = 3; // только содержимое окна + то, что рисует видеокарта
const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_SCANCODE = 0x0008; // игра читает физические клавиши
const SCAN = { enter: 0x1c, space: 0x39, alt: 0x38 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Окно Dota 2 (SDL-окно с заголовком «Dota 2»), либо 0. */
function findDotaWindow() {
  const h = FindWindowW("SDL_app", "Dota 2");
  return h && IsWindow(h) ? h : 0;
}

function isForeground(hwnd) {
  return Boolean(hwnd) && GetForegroundWindow() === hwnd;
}

/** Содержимое окна в координатах экрана, либо null (свёрнуто). */
function getClientRectOnScreen(hwnd) {
  if (!hwnd || IsIconic(hwnd)) return null;
  const r = {};
  if (!GetClientRect(hwnd, r)) return null;
  const width = r.right - r.left;
  const height = r.bottom - r.top;
  if (width <= 0 || height <= 0) return null;
  const p = { x: 0, y: 0 };
  ClientToScreen(hwnd, p);
  return { x: p.x, y: p.y, width, height };
}

/**
 * Полоса по центру окна, уменьшенная до высоты окна FRAME_H.
 * from: "screen" — с экрана (быстро, окно должно быть сверху), "window" — у самого окна (и если его закрыли другим).
 */
function captureStrip(hwnd, rect, from) {
  const k = rect.height / FRAME_H;
  const w = STRIP.width;
  const h = Math.round(FRAME_H * (STRIP.bottom - STRIP.top));
  const sx = Math.round(rect.width / 2 - (w * k) / 2);
  const sy = Math.round(rect.height * STRIP.top);
  const sw = Math.round(w * k);
  const sh = Math.round(h * k);

  const screen = GetDC(0);
  if (!screen) return null;
  const trash = [];
  const canvas = (cw, ch) => {
    const dc = CreateCompatibleDC(screen);
    const bmp = CreateCompatibleBitmap(screen, cw, ch);
    const old = SelectObject(dc, bmp);
    trash.push(() => { SelectObject(dc, old); DeleteObject(bmp); DeleteDC(dc); });
    return { dc, bmp, old };
  };
  try {
    const out = canvas(w, h);
    SetStretchBltMode(out.dc, HALFTONE);
    let ok;
    if (from === "window") {
      const full = canvas(rect.width, rect.height);
      ok = PrintWindow(hwnd, full.dc, PW_CLIENTONLY_FULL) && StretchBlt(out.dc, 0, 0, w, h, full.dc, sx, sy, sw, sh, SRCCOPY);
    } else {
      ok = StretchBlt(out.dc, 0, 0, w, h, screen, rect.x + sx, rect.y + sy, sw, sh, SRCCOPY);
    }
    if (!ok) return null;
    SelectObject(out.dc, out.old); // GetDIBits требует, чтобы картинка не была выбрана
    const data = Buffer.alloc(w * h * 4);
    const info = { biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0 };
    if (!GetDIBits(out.dc, out.bmp, 0, h, data, info, 0)) return null;
    return { data, width: w, height: h };
  } finally {
    while (trash.length) trash.pop()();
    ReleaseDC(0, screen);
  }
}

/** Кадр пустой: чёрный прямоугольник вместо игры (так бывает в полноэкранном режиме). */
function isBlank(frame) {
  let max = 0;
  for (let i = 0; i < frame.data.length; i += 4 * 37) max = Math.max(max, frame.data[i], frame.data[i + 1], frame.data[i + 2]);
  return max < 6;
}

function key(scan, up) {
  const input = { type: INPUT_KEYBOARD, ki: { wVk: 0, wScan: scan, dwFlags: KEYEVENTF_SCANCODE | (up ? KEYEVENTF_KEYUP : 0), time: 0, dwExtraInfo: 0 }, pad: [0, 0, 0, 0, 0, 0, 0, 0] };
  return SendInput(1, [input], koffi.sizeof(INPUT)) === 1;
}

/** Нажать и отпустить клавишу так же, как это делает клавиатура. */
async function pressKey(name) {
  const ok = key(SCAN[name], false);
  await sleep(60); // игра опрашивает ввод раз в кадр: слишком короткое нажатие может потеряться
  key(SCAN[name], true);
  return ok;
}

/** Зажаты Ctrl, Alt или Win: Enter превратится в другое сочетание (Alt+Enter меняет режим экрана). */
function modifiersDown() {
  return [0x11, 0x12, 0x5b, 0x5c].some((vk) => GetAsyncKeyState(vk) < 0);
}

/** Вернуть окно на передний план. */
async function bringToForeground(hwnd) {
  if (isForeground(hwnd)) return true;
  const me = GetCurrentThreadId();
  const other = GetWindowThreadProcessId(GetForegroundWindow(), null);
  const attached = other && other !== me && AttachThreadInput(me, other, true);
  BringWindowToTop(hwnd);
  SetForegroundWindow(hwnd);
  if (attached) AttachThreadInput(me, other, false);
  await sleep(150);
  if (isForeground(hwnd)) return true;
  // Windows не всегда разрешает менять окно; после нажатия Alt разрешает
  key(SCAN.alt, false);
  SetForegroundWindow(hwnd);
  key(SCAN.alt, true);
  await sleep(200);
  return isForeground(hwnd);
}

module.exports = { findDotaWindow, isForeground, getClientRectOnScreen, captureStrip, isBlank, bringToForeground, pressKey, modifiersDown, sleep };
