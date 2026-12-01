// ==UserScript==
// @name         NASRAL — помощники игр
// @namespace    local.lute-hero-autoplay
// @version      1.1.1
// @description  Лютня Hero (F8), 4 в ряд (F9), общие настройки помощников.
// @match        https://nasral.pro/*
// @run-at       document-start
// @grant        none
// @sandbox      raw
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  if (window.LuteHeroAuto) return;
  const Source = window.AudioBufferSourceNode;
  if (!Source) {
    console.warn('[Лютня авто] Web Audio недоступен.');
    return;
  }

  const originalMap = Array.prototype.map;
  const originalStart = Source.prototype.start;
  const originalStop = Source.prototype.stop;
  const defaults = {
    4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
    5: ['KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK'],
  };
  let enabled = true;
  let notes = null;
  let events = [];
  let cursor = 0;
  let clock = null;
  let context = null;
  let songBuffer = null;
  let armed = false;
  let minDuration = 1;
  let offsetMs = 0;
  let codes = [];
  let button = null;
  let status = '';
  const held = new Map();

  function settings() {
    try {
      // Read only the game's own key/timing preferences.
      return JSON.parse(localStorage.getItem('luteHero.settings') || '{}') || {};
    } catch {
      return {};
    }
  }

  function key(type, code) {
    window.dispatchEvent(new KeyboardEvent(type, {
      code,
      key: code === 'Space' ? ' ' : code.startsWith('Key') ? code.slice(3).toLowerCase() : code,
      bubbles: true,
      cancelable: true,
      repeat: false,
    }));
  }

  function releaseAll() {
    for (const code of held.values()) key('keyup', code);
    held.clear();
  }

  function show(message) {
    status = message;
    if (!button && document.body) {
      button = document.createElement('button');
      button.id = 'lute-hero-autoplay-toggle';
      button.type = 'button';
      button.title = 'Включить / выключить автоплеер — F8';
      button.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;' +
        'padding:8px 12px;border:1px solid #d4ae58;border-radius:6px;' +
        'background:#20180f;color:#ffe2a0;font:13px sans-serif;cursor:pointer';
      button.addEventListener('click', toggle);
      document.body.appendChild(button);
    }
    if (button && button.textContent !== message) button.textContent = message;
    if (button && typeof document.querySelector === 'function') {
      button.hidden = !document.querySelector('.lute-hero');
    }
  }

  function capture(candidate) {
    releaseAll();
    notes = candidate;
    events = [];
    let lastEnd = 0;
    for (const note of notes) {
      events.push({ time: note.time * 1000, note, down: true });
      if (note.duration > 0) {
        events.push({ time: (note.time + note.duration) * 1000, note, down: false });
      }
      lastEnd = Math.max(lastEnd, note.time + note.duration);
    }
    // Release a hold before pressing the next note at the same timestamp.
    events.sort((a, b) => a.time - b.time || Number(a.down) - Number(b.down));
    minDuration = Math.max(1, Math.min(5, lastEnd));
    clock = null;
    context = null;
    songBuffer = null;
    cursor = 0;
    armed = true;
    const saved = settings();
    offsetMs = Number.isFinite(saved.audioOffsetMs) ? saved.audioOffsetMs : 0;
    codes = [];
    show(enabled ? 'Авто: ВКЛ · ноты найдены' : 'Авто: ВЫКЛ · F8');
  }

  // The game clones the chart with map() before each run. Keep those live
  // references to observe judgements; never modify the notes or the score.
  function mapped(...args) {
    const result = Reflect.apply(originalMap, this, args);
    const first = result[0];
    if (first && first.lnPhase === 'waiting' && first.judged === false &&
        first.hit === false && first.missed === false &&
        result.every(n => n && Number.isFinite(n.time) && Number.isInteger(n.lane) &&
          n.lane >= 0 && n.lane < 5 && Number.isFinite(n.duration) &&
          n.duration >= 0 && n.lnPhase === 'waiting' && n.judged === false)) {
      capture(result);
    }
    return result;
  }

  function started(...args) {
    const result = Reflect.apply(originalStart, this, args);
    if (notes && (armed || (this.context === context && this.buffer === songBuffer)) &&
        this.buffer && this.buffer.duration >= minDuration) {
      const when = args[0] === undefined ? 0 : Number(args[0]);
      const offset = args[1] === undefined ? 0 : Number(args[1]);
      const audioNow = this.context.currentTime;
      const start = Math.max(audioNow, when);
      releaseAll();
      context = this.context;
      songBuffer = this.buffer;
      clock = {
        source: this,
        startsAt: start,
        // Same audio-to-performance conversion used by the game's clock.
        zeroPerf: performance.now() + (start - offset - audioNow) * 1000,
      };
      cursor = 0;
      armed = false;
    }
    return result;
  }

  function stopped(...args) {
    const result = Reflect.apply(originalStop, this, args);
    if (clock && clock.source === this) {
      clock = null;
      releaseAll();
    }
    return result;
  }

  function readCodes() {
    const saved = settings();
    const menu = document.getElementById('menuScreen');
    const strings = Number(menu?.dataset.strings || saved.strings || 5);
    const fallback = defaults[strings];
    if (!fallback) return false;
    const custom = saved.keys?.[strings];
    codes = custom?.length === strings && custom.every(k => typeof k?.key === 'string')
      ? custom.map(k => k.key) : fallback;
    return new Set(codes).size === strings;
  }

  function tick() {
    if (!enabled) { show('Авто: ВЫКЛ · F8'); return; }
    if (!clock || !notes) { show('Авто: ВКЛ · начните песню заново'); return; }
    const screen = document.getElementById('gameScreen');
    if (!screen || !screen.isConnected || screen.classList.contains('hidden')) {
      releaseAll();
      return;
    }
    if (!codes.length && !readCodes()) {
      show('Авто: неизвестные клавиши');
      return;
    }
    if (context.state !== 'running' || context.currentTime < clock.startsAt) {
      show('Авто: ВКЛ · отсчёт');
      return;
    }
    const now = performance.now() - clock.zeroPerf - offsetMs;
    while (cursor < events.length && events[cursor].time <= now) {
      const event = events[cursor];
      const note = event.note;
      const code = codes[note.lane];
      if (!code) { show('Авто: дорожки не распознаны'); return; }
      if (!note.judged) {
        if (event.down) {
          if (held.has(note.lane)) key('keyup', held.get(note.lane));
          key('keydown', code);
          if (note.duration > 0) {
            held.set(note.lane, code);
          } else {
            key('keyup', code);
          }
          // During a resume countdown the game ignores input. Retry after
          // its next animation frame switches back to the playing state.
          if (!note.judged && note.lnPhase !== 'active') {
            key('keyup', code);
            held.delete(note.lane);
            break;
          }
        } else {
          key('keyup', code);
          held.delete(note.lane);
        }
      } else if (!event.down && held.has(note.lane)) {
        key('keyup', held.get(note.lane));
        held.delete(note.lane);
      }
      cursor++;
    }
    show(cursor < events.length ? 'Авто: ВКЛ · играет · F8' : 'Авто: ВКЛ · готово · F8');
  }

  function toggle() {
    enabled = !enabled;
    if (!enabled) releaseAll();
    show(enabled ? 'Авто: ВКЛ · F8' : 'Авто: ВЫКЛ · F8');
  }

  function hotkey(event) {
    if (event.code === 'F8' && !event.repeat) {
      event.preventDefault();
      event.stopImmediatePropagation();
      toggle();
    }
  }

  Array.prototype.map = mapped;
  Source.prototype.start = started;
  Source.prototype.stop = stopped;
  window.addEventListener('keydown', hotkey, true);
  const timer = setInterval(tick, 4);
  window.LuteHeroAuto = {
    start() { enabled = true; },
    stop() { enabled = false; releaseAll(); },
    status() { return { enabled, notes: notes?.length || 0, message: status }; },
    destroy() {
      enabled = false;
      releaseAll();
      clearInterval(timer);
      window.removeEventListener('keydown', hotkey, true);
      if (Array.prototype.map === mapped) Array.prototype.map = originalMap;
      if (Source.prototype.start === started) Source.prototype.start = originalStart;
      if (Source.prototype.stop === stopped) Source.prototype.stop = originalStop;
      button?.remove();
      delete window.LuteHeroAuto;
    },
  };
  show('Авто: ВКЛ · начните песню заново');
})();

(() => {
  'use strict';

  // CONNECT4_SOLVER_START
  function createConnectFourSolver() {
    const order = [3, 2, 4, 1, 5, 0, 6];
    const directions = [[1, 0], [0, 1], [1, 1], [1, -1]];
    const lines = [];
    const inside = (c, r) => c >= 0 && c < 7 && r >= 0 && r < 6;
    for (let r = 0; r < 6; r++) for (let c = 0; c < 7; c++) {
      for (const [dc, dr] of directions) if (inside(c + 3 * dc, r + 3 * dr)) {
        lines.push([0, 1, 2, 3].map(i => (r + i * dr) * 7 + c + i * dc));
      }
    }
    let seed = 0x4c485341;
    function random32() {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      return seed >>> 0;
    }
    const hashA = Array.from({ length: 84 }, random32);
    const hashB = Array.from({ length: 84 }, random32);
    const WIN = 100000;

    function think(cells, options = {}) {
      if (!Array.isArray(cells) || cells.length !== 42 ||
          !cells.every(v => v === 0 || v === 1 || v === -1)) {
        throw new Error('Ожидается поле из 42 клеток: 0, 1 или -1');
      }
      const board = Int8Array.from(cells);
      const heights = new Int8Array(7);
      let filled = 0;
      let keyA = 0;
      let keyB = 0;
      for (let c = 0; c < 7; c++) {
        let gap = false;
        for (let r = 0; r < 6; r++) {
          const at = r * 7 + c;
          const piece = board[at];
          if (!piece) { gap = true; continue; }
          if (gap) throw new Error('На поле есть висящая монета');
          heights[c]++; filled++;
          const h = at + (piece === 1 ? 0 : 42);
          keyA ^= hashA[h]; keyB ^= hashB[h];
        }
      }
      const table = new Map();
      const deadline = performance.now() + Math.max(10, options.timeMs || 1400);
      const maxDepth = Math.min(42 - filled, options.maxDepth || 20);
      const timeout = {};
      let nodes = 0;

      function won(at, side) {
        const c = at % 7, r = Math.floor(at / 7);
        for (const [dc, dr] of directions) {
          let count = 1;
          for (const sign of [-1, 1]) {
            let col = c + dc * sign, row = r + dr * sign;
            while (inside(col, row) && board[row * 7 + col] === side) {
              count++; col += dc * sign; row += dr * sign;
            }
          }
          if (count >= 4) return true;
        }
        return false;
      }
      function winningMoves(side) {
        const moves = [];
        for (const c of order) if (heights[c] < 6) {
          const at = heights[c] * 7 + c;
          board[at] = side;
          if (won(at, side)) moves.push(c);
          board[at] = 0;
        }
        return moves;
      }
      function put(c, side) {
        const at = heights[c] * 7 + c;
        const h = at + (side === 1 ? 0 : 42);
        board[at] = side; heights[c]++; filled++;
        keyA ^= hashA[h]; keyB ^= hashB[h];
        return at;
      }
      function undo(c, at, side) {
        const h = at + (side === 1 ? 0 : 42);
        board[at] = 0; heights[c]--; filled--;
        keyA ^= hashA[h]; keyB ^= hashB[h];
      }
      function evaluate(side) {
        const weights = [0, 1, 10, 65, WIN];
        let score = 0;
        for (const line of lines) {
          let us = 0, them = 0;
          for (const at of line) {
            if (board[at] === 1) us++;
            else if (board[at] === -1) them++;
          }
          if (!them) score += weights[us];
          if (!us) score -= weights[them];
        }
        for (let r = 0; r < 6; r++) score += board[r * 7 + 3] * 4;
        return side * score;
      }
      function search(depth, alpha, beta, side, ply) {
        nodes++;
        if ((nodes & 511) === 0 && performance.now() >= deadline) throw timeout;
        if (winningMoves(side).length) return WIN - ply;
        if (filled === 42) return 0;
        const forced = winningMoves(-side);
        if (forced.length > 1) return -WIN + ply + 1;
        if (depth <= 0 && !forced.length) return evaluate(side);
        const index = keyA ^ (side === 1 ? 0 : 0x6d2b79f5);
        const previous = table.get(index);
        const cached = previous?.verify === keyB ? previous : null;
        if (cached && cached.depth >= depth) {
          if (cached.flag === 0) return cached.score;
          if (cached.flag === 1) alpha = Math.max(alpha, cached.score);
          if (cached.flag === 2) beta = Math.min(beta, cached.score);
          if (alpha >= beta) return cached.score;
        }
        const initialAlpha = alpha, initialBeta = beta;
        let best = -Infinity, bestMove = null;
        const moves = forced.length ? forced : order.filter(c => heights[c] < 6);
        if (cached && moves.includes(cached.move)) {
          moves.splice(moves.indexOf(cached.move), 1); moves.unshift(cached.move);
        }
        for (const c of moves) {
          const at = put(c, side);
          let score;
          try { score = -search(Math.max(0, depth - 1), -beta, -alpha, -side, ply + 1); }
          finally { undo(c, at, side); }
          if (score > best) { best = score; bestMove = c; }
          alpha = Math.max(alpha, score);
          if (alpha >= beta) break;
        }
        if (table.size < 250000) table.set(index, {
          verify: keyB, depth, score: best, move: bestMove,
          flag: best <= initialAlpha ? 2 : best >= initialBeta ? 1 : 0,
        });
        return best;
      }
      for (let at = 0; at < 42; at++) if (board[at] && won(at, board[at])) {
        return { column: null, depth: 0, nodes, score: board[at] * WIN };
      }
      const legal = order.filter(c => heights[c] < 6);
      if (!legal.length) return { column: null, depth: 0, nodes, score: 0 };
      const wins = winningMoves(1);
      if (wins.length) return { column: wins[0], depth: 1, nodes, score: WIN };
      const blocks = winningMoves(-1);
      if (blocks.length === 1) return { column: blocks[0], depth: 1, nodes, score: 0 };
      if (filled === 0) return { column: 3, depth: 0, nodes, score: 0 };
      let result = { column: legal[0], depth: 0, nodes, score: 0 };
      for (let depth = 1; depth <= maxDepth; depth++) {
        let best = -Infinity, bestMove = result.column;
        const moves = [result.column, ...legal.filter(c => c !== result.column)];
        try {
          for (const c of moves) {
            const at = put(c, 1);
            let score;
            try { score = -search(depth - 1, -Infinity, -best, -1, 1); }
            finally { undo(c, at, 1); }
            if (score > best) { best = score; bestMove = c; }
          }
          result = { column: bestMove, depth, nodes, score: best };
        } catch (error) {
          if (error !== timeout) throw error;
          break;
        }
        if (Math.abs(best) >= WIN - 42 || performance.now() >= deadline) break;
      }
      return { ...result, nodes };
    }
    return { think };
  }
  // CONNECT4_SOLVER_END

  if (typeof document.querySelector !== 'function' || window.NasralHelpers) return;
  const settingsKey = 'nasral.helpers.settings';
  const preferences = { lute: true, connect4: true, auto: true, hardest: true, nextGame: false, timeMs: 1500 };
  try {
    const saved = JSON.parse(localStorage.getItem(settingsKey) || '{}');
    for (const name of ['lute', 'connect4', 'auto', 'hardest', 'nextGame']) {
      if (typeof saved?.[name] === 'boolean') preferences[name] = saved[name];
    }
    if ([500, 1500, 4000].includes(saved?.timeMs)) preferences.timeMs = saved.timeMs;
  } catch { /* Default preferences also work when storage is unavailable. */ }
  let panel = null;
  let message = 'Откройте игру «4 в ряд»';
  let worker = null;
  let generation = 0;
  let pending = null;
  let recommendation = null;
  let played = null;
  let lastCount = 0;
  let nextRound = null;

  function save() {
    try { localStorage.setItem(settingsKey, JSON.stringify(preferences)); } catch { /* Optional. */ }
  }
  function clearHighlight() {
    document.querySelectorAll('[data-nasral-best]').forEach(el => el.removeAttribute('data-nasral-best'));
  }
  function cancel() {
    generation++;
    worker?.terminate(); worker = null;
    pending = null; recommendation = null; played = null;
    clearHighlight();
  }
  function readBoard() {
    const root = document.querySelector('.connect4');
    if (!root || !root.isConnected || !root.getClientRects().length) return null;
    const cells = Array(42).fill(0);
    for (const coin of root.querySelectorAll('.c4-coins > .c4-coin')) {
      const c = Number(coin.style.getPropertyValue('--col'));
      const r = 5 - Number(coin.style.getPropertyValue('--row'));
      if (!Number.isInteger(c) || !Number.isInteger(r) || c < 0 || c > 6 || r < 0 || r > 5) return null;
      const piece = coin.classList.contains('c4-coin--player') ? 1 :
        coin.classList.contains('c4-coin--bot') ? -1 : 0;
      if (!piece || cells[r * 7 + c]) return null;
      cells[r * 7 + c] = piece;
    }
    const buttons = Array.from(root.querySelectorAll('.c4-cols .c4-col'));
    const level = root.querySelector('.c4-player--bot .c4-player__level')?.textContent.trim();
    const localBot = ['Лёгкий', 'Средний', 'Сложный'].includes(level);
    return {
      root, cells, buttons, localBot,
      key: cells.join(','), count: cells.filter(Boolean).length,
      ready: localBot && buttons.length === 7 && buttons.some(b => b.getAttribute('aria-disabled') === 'false'),
      result: root.querySelector('.c4-panel__head')?.textContent.trim() || '',
    };
  }
  function play() {
    const state = readBoard();
    if (!preferences.connect4 || !state?.ready || !recommendation ||
        state.key !== recommendation.key || played === state.key) return;
    const button = state.buttons[recommendation.result.column];
    if (!button || button.getAttribute('aria-disabled') !== 'false') return;
    played = state.key;
    button.click();
    clearHighlight();
  }
  function receive(reply) {
    if (!pending || reply.id !== pending.id) return;
    pending = null;
    const state = readBoard();
    if (!preferences.connect4 || !state?.ready || state.key !== reply.key) return;
    if (reply.error) { message = 'Не удалось рассчитать ход: ' + reply.error; return; }
    recommendation = { key: reply.key, result: reply.result };
    const column = reply.result.column;
    if (column === null) { message = 'Партия завершена'; return; }
    state.buttons[column]?.setAttribute('data-nasral-best', 'true');
    message = '4 в ряд: столбец ' + (column + 1) + ' · глубина ' + reply.result.depth;
    if (preferences.auto) play();
  }
  function calculate(state) {
    if (!worker) {
      const code = '(' + createConnectFourSolver.toString() + ')();';
      const url = URL.createObjectURL(new Blob([
        'const solver=' + code + '\nself.onmessage=({data})=>{try{' +
        'self.postMessage({...data,result:solver.think(data.cells,data.options)})' +
        '}catch(e){self.postMessage({...data,error:String(e.message||e)})}};'
      ], { type: 'text/javascript' }));
      try { worker = new Worker(url); }
      finally { URL.revokeObjectURL(url); }
      worker.onmessage = event => receive(event.data);
      worker.onerror = () => { cancel(); message = 'Браузер не разрешил расчёт ходов'; };
    }
    pending = { id: ++generation, key: state.key };
    recommendation = null;
    clearHighlight();
    message = '4 в ряд: рассчитываю ход…';
    worker.postMessage({ ...pending, cells: state.cells, options: { timeMs: preferences.timeMs, maxDepth: 22 } });
  }
  function change(name, value) {
    preferences[name] = value;
    save(); cancel();
    if (name === 'lute') window.LuteHeroAuto?.[value ? 'start' : 'stop']();
  }
  function startNextGame(state) {
    if (!preferences.nextGame || !state.localBot) { nextRound = null; return; }
    const button = state.root.querySelector('.c4-side .c4-go');
    if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    if (nextRound?.button !== button) {
      nextRound = { button, due: performance.now() + 1000, clicked: false };
    }
    if (!nextRound.clicked && performance.now() >= nextRound.due) {
      nextRound.clicked = true;
      button.click();
    }
  }
  function mount() {
    if (!document.body) return;
    // A body-level overlay is inert behind showModal(), regardless of z-index.
    // Reuse the same panel so opening/closing game dialogs preserves its state.
    const dialogs = document.querySelectorAll('dialog:modal');
    const host = dialogs[dialogs.length - 1] || document.body;
    if (panel) {
      if (panel.parentElement !== host) host.appendChild(panel);
      return;
    }
    panel = document.createElement('section');
    panel.className = 'nasral-helpers';
    panel.setAttribute('aria-label', 'Помощники NASRAL');
    panel.innerHTML = '<style>' +
      '.nasral-helpers{position:fixed;right:12px;bottom:12px;z-index:2147483647;width:280px;' +
      'padding:10px;border:1px solid #bc9653;border-radius:8px;background:#20180f;color:#ffe2a0;' +
      'font:13px/1.6 sans-serif;box-shadow:0 3px 18px #0008}' +
      '.nasral-helpers button,.nasral-helpers select{color:inherit;background:#382b1d;border:1px solid #9b7e47;' +
      'border-radius:4px;padding:5px 8px;cursor:pointer;font:inherit}' +
      '.nasral-helpers label{display:block;margin-top:6px}.nasral-helpers input{margin-right:7px}' +
      '.nasral-helpers button:focus-visible,.nasral-helpers select:focus-visible{outline:2px solid #ffe2a0}' +
      '.nasral-helpers [hidden]{display:none}.nasral-helpers [data-controls]{padding-top:6px}' +
      '.nasral-helpers [data-message]{padding-top:6px;overflow-wrap:anywhere}' +
      '.nasral-helpers [data-move]{margin-top:8px}' +
      '.c4-col[data-nasral-best]{outline:4px solid #7ee081!important;background:#7ee08133!important}' +
      '</style><button type="button" data-toggle aria-expanded="false">Помощники · настройки</button>' +
      '<div data-message role="status" aria-live="polite"></div><div data-controls hidden>' +
      '<label><input type="checkbox" data-setting="lute">Лютня Hero · F8</label>' +
      '<label><input type="checkbox" data-setting="connect4">4 в ряд · F9</label>' +
      '<label><input type="checkbox" data-setting="auto">Ходить автоматически</label>' +
      '<label><input type="checkbox" data-setting="nextGame">Автоматически начинать новую игру</label>' +
      '<label><input type="checkbox" data-setting="hardest">Выбирать сложного бота</label>' +
      '<label>Расчёт хода <select data-setting="timeMs"><option value="500">Быстрый · 0,5 с</option>' +
      '<option value="1500">Сильный · 1,5 с</option><option value="4000">Максимум · 4 с</option></select></label>' +
      '<button type="button" data-move>Сделать рекомендованный ход</button></div>';
    panel.querySelector('[data-toggle]').addEventListener('click', event => {
      const controls = panel.querySelector('[data-controls]');
      controls.hidden = !controls.hidden;
      event.currentTarget.setAttribute('aria-expanded', String(!controls.hidden));
    });
    panel.querySelectorAll('[data-setting]').forEach(input => {
      const name = input.dataset.setting;
      if (name === 'timeMs') input.value = String(preferences[name]);
      else input.checked = preferences[name];
      input.addEventListener('change', () => change(name, name === 'timeMs' ? Number(input.value) : input.checked));
    });
    panel.querySelector('[data-move]').addEventListener('click', play);
    host.appendChild(panel);
  }
  function update() {
    mount();
    const lute = window.LuteHeroAuto?.status();
    if (lute && lute.enabled !== preferences.lute) {
      preferences.lute = lute.enabled; save();
      if (panel) panel.querySelector('[data-setting="lute"]').checked = lute.enabled;
    }
    const state = readBoard();
    if (!state?.result) nextRound = null;
    if (!preferences.connect4) message = '4 в ряд: выключено · F9';
    else if (!state) {
      if (pending || recommendation) cancel();
      message = 'Откройте игру «4 в ряд»';
    } else if (state.result) {
      if (pending || recommendation) cancel();
      message = '4 в ряд: ' + state.result;
      startNextGame(state);
    } else if (!state.localBot) {
      message = '4 в ряд: выберите соперника-бота';
      if (preferences.hardest) state.root.querySelector('.c4-bot--hard')?.click();
    } else {
      if (state.count < lastCount) cancel();
      if (!state.ready) {
        clearHighlight();
        message = '4 в ряд: ход соперника или анимация';
      } else if (!pending && recommendation?.key !== state.key && played !== state.key) {
        try { calculate(state); }
        catch { cancel(); message = 'Не удалось запустить расчёт ходов'; }
      }
    }
    lastCount = state?.count || 0;
    if (panel) {
      const label = panel.querySelector('[data-message]');
      if (label.textContent !== message) label.textContent = message;
      panel.querySelector('[data-move]').disabled = !state?.ready || recommendation?.key !== state?.key;
    }
  }
  function hotkey(event) {
    if (event.code !== 'F9' || event.repeat) return;
    event.preventDefault(); event.stopImmediatePropagation();
    change('connect4', !preferences.connect4);
    if (panel) panel.querySelector('[data-setting="connect4"]').checked = preferences.connect4;
  }
  if (!preferences.lute) window.LuteHeroAuto?.stop();
  window.addEventListener('keydown', hotkey, true);
  const timer = setInterval(update, 200);
  window.NasralHelpers = {
    createSolver: createConnectFourSolver,
    getSettings: () => ({ ...preferences }),
    status: () => ({ message, calculating: Boolean(pending), recommendation: recommendation?.result || null }),
    destroy() {
      cancel(); clearInterval(timer);
      window.removeEventListener('keydown', hotkey, true);
      panel?.remove();
      delete window.NasralHelpers;
    },
  };
})();
