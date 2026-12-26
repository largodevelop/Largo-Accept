"use strict";

const win32 = require("./win32");
const { findAcceptButton } = require("./detector");

const LOOK_MS = 400; // окно матча висит десятки секунд, чаще смотреть незачем
const FAST_MS = 200; // кнопка замечена: проверяем быстрее
const CONFIRM = 2; // столько кадров подряд должна быть кнопка
const AFTER_KEY_MS = 700; // игра прячет кнопку за 0,3 с
const GONE = 2; // столько кадров без кнопки: окно закрылось
const KEYS = ["enter", "space"]; // в окне матча фокус стоит на «Принять», срабатывают обе
const MAX_TRIES = 10;
const ACCEPTED_MS = 8000; // сколько показывать «Матч принят»

/**
 * Автопринятие: ждёт окно «Игра найдена» и нажимает Enter, а если кнопка осталась — пробел.
 * Клавиши уходят, только когда кнопка видна и Dota на переднем плане.
 * onStatus: "idle" | "no-dota" | "minimized" | "watching" | "accepting" | "accepted" | "failed"
 */
function createAcceptWorker({ onStatus = () => {}, log = () => {}, api = win32 } = {}) {
  let run = 0; // номер запуска: старый цикл сам заканчивается, когда номер сменился
  let status = "idle";
  let source = "screen";

  function setStatus(next) {
    if (next === status) return;
    status = next;
    onStatus(next);
  }

  /** "none" — нет окна, "min" — свёрнуто, null — кнопки нет, иначе найденная кнопка */
  function look() {
    const hwnd = api.findDotaWindow();
    if (!hwnd) return { state: "none" };
    const rect = api.getClientRectOnScreen(hwnd);
    if (!rect) return { state: "min" };
    // Dota закрыта другим окном: снимаем её саму, а не то, что сверху
    const front = api.isForeground(hwnd);
    let from = front ? source : "window";
    let frame = api.captureStrip(hwnd, rect, from);
    if (front && (!frame || api.isBlank(frame))) {
      from = from === "screen" ? "window" : "screen";
      frame = api.captureStrip(hwnd, rect, from);
      if (frame && !api.isBlank(frame)) source = from;
    }
    return { state: "ok", hwnd, button: frame ? findAcceptButton(frame) : null };
  }

  async function loop(id) {
    const alive = () => id === run;
    let seen = 0, gone = 0, tries = 0, acceptedAt = 0;
    while (alive()) {
      let wait = LOOK_MS;
      try {
        const now = look();
        if (now.state !== "ok") {
          seen = gone = tries = 0;
          setStatus(now.state === "none" ? "no-dota" : "minimized");
        } else if (!now.button) {
          seen = 0;
          gone++;
          if (gone < GONE) wait = FAST_MS;
          else {
            if (tries > 0) {
              acceptedAt = Date.now();
              log(`принято, нажатий: ${tries}`);
              tries = 0;
              setStatus("accepted");
            } else if (Date.now() - acceptedAt > ACCEPTED_MS) setStatus("watching");
          }
        } else {
          gone = 0;
          seen++;
          wait = FAST_MS;
          if (seen >= CONFIRM && tries < MAX_TRIES) {
            setStatus("accepting");
            if (!api.isForeground(now.hwnd)) {
              const ok = await api.bringToForeground(now.hwnd);
              log(`Dota была не сверху, вывел вперёд: ${ok ? "да" : "нет"}`);
            } else if (!api.modifiersDown()) {
              const name = KEYS[tries % KEYS.length];
              tries++;
              log(`кнопка найдена (сходство ${now.button.score.toFixed(2)}), нажимаю ${name}`);
              await api.pressKey(name);
              wait = AFTER_KEY_MS;
            }
          } else if (tries >= MAX_TRIES) {
            if (status !== "failed") log("кнопка не исчезла после всех нажатий");
            setStatus("failed");
            wait = LOOK_MS;
          }
        }
      } catch (error) {
        log(`ошибка: ${error && error.message}`);
        wait = 1000;
      }
      await api.sleep(wait);
    }
  }

  return {
    start() {
      if (status !== "idle") return;
      setStatus("watching");
      void loop(++run);
    },
    stop() {
      run++;
      setStatus("idle");
    },
    isRunning: () => status !== "idle",
  };
}

module.exports = { createAcceptWorker };
