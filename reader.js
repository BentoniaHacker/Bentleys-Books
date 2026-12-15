/*
  Bentley's Books - web reader (GitHub Pages)
  Same design as the Python reader, same published folder.

    PART 1  data layer     fetch() + localStorage
    PART 2  layout engine  fonts, text breaking, pages, floats, search (pure logic, no DOM except font measuring)
    PART 3  app            library (HTML) + reader (one <canvas>)

  Everything is camelCase on purpose. No libraries, no build step.
*/
"use strict";

// =====================================================================================
// PART 1 - DATA LAYER
// =====================================================================================
const PUBLISHED = "published";                       // folder next to index.html that the admin app fills
const STATE_KEY = "bentleysBooks.state.v1";

const store = {
  cache: new Map(),
  async readJson(path) {
    try {
      const res = await fetch(path, { cache: "no-cache" });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) { return null; }
  },
  async loadLibrary() {
    const lib = (await this.readJson(`${PUBLISHED}/library.json?t=${Date.now()}`)) || {}, books = lib.books || [];
    let sections = lib.sections;
    if (!Array.isArray(sections)) {                                  // older library: one section per year
      const years = [...new Set(books.map(b => b.year || 0))].sort((a, b) => b - a);
      sections = years.map(y => ({ id: "y" + y, name: y ? String(y) : "Other" }));
      books.forEach(b => { if (b.section === undefined) b.section = "y" + (b.year || 0); });
    }
    return { books, sections };
  },
  async loadBook(id) { return this.readJson(`${PUBLISHED}/books/${id}/book.json`); },
  async loadChapter(id, file) {
    const key = id + "/" + file;
    if (!this.cache.has(key)) this.cache.set(key, (await this.readJson(`${PUBLISHED}/books/${id}/${file}`)) || { blocks: [] });
    return this.cache.get(key);
  },
  assetUrl(id, rel) { return `${PUBLISHED}/books/${id}/${rel}`; },
};

const themeNames = ["paper", "sepia", "night"];
const themes = {
  paper: { bg: "#fbf9f5", ink: "#26231f", muted: "#8e877d", accent: "#b3392f", line: "#e8e2d8", hit: "#ffe39a", card: "#f1ede4" },
  sepia: { bg: "#f3ead7", ink: "#4a3b2a", muted: "#948462", accent: "#9a4a2a", line: "#e2d6bb", hit: "#f0c96a", card: "#eadfc6" },
  night: { bg: "#161719", ink: "#d9d5cd", muted: "#85827b", accent: "#e07a5f", line: "#2a2b2e", hit: "#6b5311", card: "#1f2023" },
};

const state = (() => {
  let data = { settings: { theme: "paper", fontSize: (window.innerWidth < 600 ? 18 : 20), fontMode: "book", lineSpacing: "book", viewMode: "calm" }, books: {} };
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY) || "{}");
    Object.assign(data.settings, saved.settings || {});
    data.books = saved.books || {};
  } catch (e) { /* private mode etc. */ }
  const s = data.settings;
  if (!themes[s.theme]) s.theme = "paper";
  if (!["book", "tight", "normal", "roomy"].includes(s.lineSpacing)) s.lineSpacing = "book";
  if (!["full", "calm", "immersive"].includes(s.viewMode)) s.viewMode = "calm";
  s.fontSize = Math.max(11, Math.min(36, parseInt(s.fontSize, 10) || 20));
  if (typeof s.fontMode !== "string") s.fontMode = "book";
  return {
    data,
    settings: s,
    book(id) {
      const st = (data.books[id] = data.books[id] || {});
      for (const [k, v] of [["chapter", 0], ["block", 0], ["pos", 0], ["percent", 0], ["lastOpened", 0]]) if (st[k] === undefined) st[k] = v;
      if (!st.bookmarks) st.bookmarks = [];
      return st;
    },
    save() { try { localStorage.setItem(STATE_KEY, JSON.stringify(data)); } catch (e) { /* ignore */ } },
  };
})();


// =====================================================================================
// PART 2 - LAYOUT ENGINE
//   A "spec" is a font: [cssFamily, pixelSize, bold, italic]
//   env supplies: width, height, baseSize, resolveFamily, measure, metrics, imageBox, lineFactor
// =====================================================================================
const textTypes = ["p", "h1", "h2", "h3", "quote", "li", "pre"];
const headTypes = ["h1", "h2", "h3"];
const baseStyle = { size: 1.0, family: "", align: "left", indent: 0.0, mt: 0.0, mb: 0.7, ml: 0.0, mr: 0.0, lh: 0.0, bold: false };
const defaultStyles = {
  h1: { size: 1.7, align: "center", mt: 1.2, mb: 0.8, bold: true },
  h2: { size: 1.35, align: "center", mt: 1.0, mb: 0.6, bold: true },
  h3: { size: 1.15, mt: 0.8, mb: 0.5, bold: true },
  quote: { ml: 1.8, mr: 1.8 }, li: { ml: 1.6, mb: 0.3 }, pre: { family: "monospace" },
  hr: { mt: 0.8, mb: 0.8 }, img: { mt: 0.5, mb: 0.5 },
};

function styleOf(block) {
  return Object.assign({}, baseStyle, defaultStyles[block.type] || {}, block.style || {});
}
function blockText(block) { return (block.runs || []).map(r => r[0]).join(""); }
const specKey = spec => spec.join("|");
const cmpAnchor = (a, b) => (a[0] - b[0]) || (a[1] - b[1]);

const genericClasses = { "serif": "serif", "sans-serif": "sans", "monospace": "mono", "cursive": "script", "fantasy": "serif",
  "system-ui": "sans", "ui-serif": "serif", "ui-sans-serif": "sans" };
const fontHints = [
  ["mono", ["courier", "menlo", "monaco", "consolas", "mono", "lucida console", "andale", "typewriter"]],
  ["script", ["snell", "zapfino", "brush", "chancery", "script", "handwriting", "bradley"]],
  ["sans", ["helvetica", "arial", "gill", "futura", "verdana", "tahoma", "calibri", "segoe", "avenir", "optima", "myriad",
    "lucida sans", "frutiger", "trebuchet", "sans", "roboto", "lato", "inter", "geneva"]],
  ["serif", ["garamond", "minion", "palatino", "baskerville", "caslon", "bembo", "georgia", "times", "bookman", "cambria",
    "charter", "sabon", "utopia", "didot", "hoefler", "iowan", "antiqua", "century", "plantin", "jenson", "crimson", "lora",
    "merriweather", "serif"]],
];
const genericCss = { serif: "serif", sans: "sans-serif", mono: "monospace", script: "cursive" };

function hintClass(low) {
  for (const [cls, words] of fontHints) if (words.some(w => low.includes(w))) return cls;
  return null;
}

function smallCaps(part, spec, on) {
  if (!on) return [[part, spec]];
  const small = [spec[0], Math.max(6, Math.floor(spec[1] * 0.8)), spec[2], spec[3]];
  const pieces = [];
  for (const ch of part) {
    const isCap = ch !== ch.toLowerCase() || !/\p{L}/u.test(ch);
    const [text, useSpec] = isCap ? [ch, spec] : [ch.toUpperCase(), small];
    const last = pieces[pieces.length - 1];
    if (last && specKey(last[1]) === specKey(useSpec)) last[0] += text; else pieces.push([text, useSpec]);
  }
  return pieces;
}

function tokenize(block, st, env) {
  const kind = block.type, pre = kind === "pre";
  const keep = st.ws === "pre" && !pre;          // white-space: pre-wrap (Pages): tabs and spaces count
  const tokens = [];
  let word = null, pos = 0;
  const flush = () => { if (word) { tokens.push(word); word = null; } };
  for (const run of block.runs) {
    const text = run[0].replace(/\r/g, ""), flags = run[1], extra = run[2] || {};
    const family = (extra.family !== undefined ? extra.family : st.family) || (pre ? "monospace" : "");
    const spec = [env.resolveFamily(family), Math.max(7, Math.round(env.baseSize * (extra.size !== undefined ? extra.size : st.size))),
      flags.includes("b") || !!st.bold, flags.includes("i")];
    const rise = (extra.raise || 0) * spec[1], sc = !!extra.sc;
    const parts = text.split(keep ? /(\n|\t| )/ : /(\n|[ \t\r\f\v]+)/);
    for (const part of parts) {
      if (!part) continue;
      if (part === "\n") {
        flush(); tokens.push({ k: "nl" }); pos += 1;
      } else if (keep && part === "\t") {
        flush(); tokens.push({ k: "tab", w: 0, tab: 8 * env.measure(spec, " ") }); pos += 1;
      } else if (/^\s+$/.test(part) && !pre) {
        flush();
        const last = tokens[tokens.length - 1];
        if (keep || !(last && last.k === "sp")) tokens.push({ k: "sp", w: env.measure(spec, " ") });
        pos += part.length;
      } else {
        if (!word) word = { k: "w", pieces: [], w: 0, pos };
        for (const [seg, segSpec] of smallCaps(part, spec, sc)) {
          const w = env.measure(segSpec, seg);
          word.pieces.push([seg, segSpec, rise, w]);
          word.w += w;
        }
        pos += part.length;
      }
    }
  }
  flush();
  return tokens;
}

function buildLine(items, width, kind, first, st, block, env, availW, pos) {
  const base = env.baseSize;
  let x0 = first ? Math.max(st.indent * base, -st.ml * base) : 0;
  const avail = availW - x0;
  const gaps = items.filter(it => it.k === "sp").length;
  const align = block.type === "pre" ? "left" : st.align;
  let extra = 0;
  if (align === "justify" && kind === "wrap" && gaps) extra = Math.max(0, (avail - width) / gaps);
  else if (align === "center") x0 += Math.max(0, (avail - width) / 2);
  else if (align === "right") x0 += Math.max(0, avail - width);
  let x = x0, asc = 0, desc = 0, px = 0;
  const out = [];
  for (const it of items) {
    if (it.k === "sp") { x += it.w + extra; continue; }
    if (it.k === "tab") { x += it.w; continue; }
    for (const [text, spec, rise, w] of it.pieces) {
      const [a, d] = env.metrics(spec);
      asc = Math.max(asc, a); desc = Math.max(desc, d); px = Math.max(px, spec[1]);
      out.push({ x, t: text, spec, w, rise, a, d });
      x += w;
    }
  }
  if (!out.length) {
    const spec = [env.resolveFamily(st.family), Math.max(7, Math.round(base * st.size)), false, false];
    [asc, desc] = env.metrics(spec); px = spec[1];
  }
  const h = Math.max(px * env.lineFactor(st), asc + desc);
  return { items: out, h, base: (h - (asc + desc)) / 2 + asc, pos };
}

class LineBreaker {
  /* Hands out one wrapped line at a time, so the width can change line by line (text around pictures). */
  constructor(block, st, env) {
    this.block = block; this.st = st; this.env = env;
    this.tokens = tokenize(block, st, env);
    this.pre = block.type === "pre";
    this.keep = st.ws === "pre" && !this.pre;
    this.i = 0; this.first = true; this.hard = true;
  }
  done() { return this.i >= this.tokens.length; }
  snapshot() { return [this.i, this.first, this.hard]; }
  restore(s) { [this.i, this.first, this.hard] = s; }
  nextLine(availW) {
    const st = this.st, base = this.env.baseSize, tokens = this.tokens;
    const startX = () => (this.first ? Math.max(st.indent * base, -st.ml * base) : 0);
    const cur = []; let curW = 0, linePos = 0, kind = "end";
    while (this.i < tokens.length) {
      const tok = tokens[this.i], k = tok.k;
      if (k === "nl") { this.i++; this.hard = true; kind = "break"; break; }
      if (k === "sp" || k === "tab") {
        if (cur.length || (this.hard && this.keep)) {
          if (k === "tab") { const here = startX() + curW; tok.w = (Math.floor(here / tok.tab) + 1) * tok.tab - here; }
          cur.push(tok); curW += tok.w;
        }
        this.i++; continue;
      }
      const limit = this.pre ? 1e9 : availW - startX();
      if (cur.length && curW + tok.w > limit) { this.hard = false; kind = "wrap"; break; }
      if (!cur.length) linePos = tok.pos;
      cur.push(tok); curW += tok.w; this.hard = false; this.i++;
    }
    if (!cur.length && kind === "end") return null;
    while (cur.length && cur[cur.length - 1].k === "sp") curW -= cur.pop().w;
    const line = buildLine(cur, curW, kind, this.first, st, this.block, this.env, availW, linePos);
    this.first = false;
    return line;
  }
}

function breakLines(block, st, env, availW) {
  const lb = new LineBreaker(block, st, env), lines = [];
  while (!lb.done()) { const line = lb.nextLine(availW); if (line === null) break; lines.push(line); }
  return lines;
}

function layoutChapter(blocks, env) {
  /* Blocks -> pages. Each page: {items, first: [blockIndex, charOffset], floats} */
  const W = env.width, H = env.height, base = env.baseSize;
  if (blocks.length === 1 && blocks[0].type === "img" && env.canvasW) {          // a cover / full-page picture
    const box = env.imageBox(blocks[0].src, env.canvasW * 0.94, env.canvasH * 0.94);
    if (box) {
      const [w, h] = box;
      return [{ items: [{ kind: "img", src: blocks[0].src, x: (env.canvasW - w) / 2 - env.left, y: (env.canvasH - h) / 2 - env.top, w, h }],
        first: [0, 0], cover: true, floats: [] }];
    }
  }
  const pages = [], state = { cur: null, y: 0, mb: 0, force: false };
  const startPage = () => { state.cur = { items: [], first: null, floats: [] }; pages.push(state.cur); state.y = 0; state.mb = 0; };
  const isBlank = b => textTypes.includes(b.type) && !blockText(b).trim();
  const zoneAt = (page, top, height) => {
    let left = 0, right = 0;
    for (const f of page.floats) if (f.y1 > top && f.y0 < top + height) { if (f.side === "left") left = Math.max(left, f.w); else right = Math.max(right, f.w); }
    return [left, right];
  };
  const emit = (page, bi, ln, xOff, top, block, withMarker, st) => {
    if (!page.first) page.first = [bi, ln.pos];
    for (const it of ln.items) page.items.push({ kind: "t", x: xOff + it.x, y: top + ln.base - it.rise, t: it.t, spec: it.spec, w: it.w, a: it.a, d: it.d });
    if (withMarker && block.marker) {
      const mspec = [env.resolveFamily(st.family), Math.max(7, Math.round(base * st.size)), false, false];
      const mw = env.measure(mspec, block.marker), [a, d] = env.metrics(mspec);
      page.items.push({ kind: "t", x: xOff - mw - 0.45 * base, y: top + ln.base, t: block.marker, spec: mspec, w: mw, a, d });
    }
  };

  const place = (bi, block) => {
    let cur = state.cur;
    const st = styleOf(block), kind = block.type, mt = st.mt * base, mb = st.mb * base;
    if ((st.pageBreak || block.pageBreak) && cur.items.length) { startPage(); cur = state.cur; }
    let gap = cur.items.length ? Math.max(state.mb, mt) : 0;

    if (kind === "hr") {
      if (state.y + gap + 6 > H && cur.items.length) { startPage(); cur = state.cur; gap = 0; }
      cur.items.push({ kind: "rule", x: W * 0.4, w: W * 0.2, y: state.y + gap + 3 });
      if (!cur.first) cur.first = [bi, 0];
      state.y += gap + 6; state.mb = mb; return;
    }

    if (kind === "img") {
      const side = block.float || "";
      const wanted = (st.w || 0) * base;
      const limit = wanted ? Math.min(side ? W * 0.45 : W, wanted) : (side ? W * 0.45 : W);
      const box = env.imageBox(block.src, limit, H * 0.92);
      if (!box) return;
      const [w, h] = box;
      if (state.y + gap + h > H && cur.items.length) { startPage(); cur = state.cur; gap = 0; }
      const y0 = state.y + gap;
      const align = side || st.align;
      const x = align === "left" ? 0 : (align === "right" ? W - w : (W - w) / 2);
      cur.items.push({ kind: "img", src: block.src, x, y: y0, w, h });
      if (!cur.first) cur.first = [bi, 0];
      if (side) {                                   // text keeps flowing beside the picture, starting at its top edge
        const gapPx = (side === "left" ? st.mr : st.ml) * base;
        cur.floats.push({ side, w: w + Math.max(gapPx, 0.4 * base), y0, y1: y0 + h + mb });
        state.y = y0; state.mb = 0;
      } else { state.y = y0 + h; state.mb = mb; }
      return;
    }

    const ml = st.ml * base;
    const availW0 = Math.max(W * 0.3, W - ml - st.mr * base);
    const lb = new LineBreaker(block, st, env);

    if (cur.floats.length && Math.max(...cur.floats.map(f => f.y1)) > state.y) {   // wrap around a picture
      let first = true;
      while (!lb.done()) {
        cur = state.cur;
        const g = (first && cur.items.length) ? Math.max(state.mb, mt) : 0;
        const top = state.y + g;
        const [left, right] = zoneAt(cur, top, base * 1.3);
        const snap = lb.snapshot();
        const line = lb.nextLine(Math.max(W * 0.25, availW0 - left - right));
        if (line === null) break;
        if (top + line.h > H && cur.items.length) { lb.restore(snap); startPage(); first = false; continue; }
        emit(cur, bi, line, ml + left, top, block, false, st);
        state.y = top + line.h; first = false;
      }
      state.mb = mb; return;
    }

    const lines = breakLines(block, st, env, availW0);
    if (!lines.length) return;
    let i = 0;
    while (i < lines.length) {
      cur = state.cur;
      const g = (i === 0 && cur.items.length) ? Math.max(state.mb, mt) : 0;
      const room = H - state.y - g;
      let fit = 0, acc = 0;
      for (let n = i; n < lines.length; n++) { if (acc + lines[n].h <= room + 0.5) { acc += lines[n].h; fit++; } else break; }
      const remaining = lines.length - i;
      if (fit < remaining) {
        if (i === 0 && cur.items.length && (fit < 2 || headTypes.includes(kind))) { startPage(); continue; }
        if (fit === 0) fit = 1;
        else if (remaining - fit === 1 && fit >= 3) fit -= 1;       // keep two lines for the next page (widow control)
      } else if (headTypes.includes(kind) && i === 0 && cur.items.length && room - acc < 3 * base) {
        startPage(); continue;                                      // keep a heading with what follows
      }
      let top = state.y + g;
      for (let n = 0; n < fit; n++) { emit(cur, bi, lines[i + n], ml, top, block, i === 0 && n === 0, st); top += lines[i + n].h; }
      state.y = top; i += fit;
      if (i < lines.length) startPage();
    }
    state.mb = mb;
  };

  startPage();
  let lastReal = -1;
  blocks.forEach((b, i) => { if (!isBlank(b)) lastReal = i; });
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    if (bi > lastReal) break;                       // stray empty paragraphs at the very end would make a blank page
    if (state.force) {                              // the book asked for a page break after the previous block
      if (isBlank(block)) continue;
      state.force = false;
      if (state.cur.items.length) startPage();
    }
    place(bi, block);
    if (block.breakAfter) state.force = true;
  }
  const kept = pages.filter(p => p.items.length);
  kept.forEach(p => { if (!p.first) p.first = [0, 0]; });
  return kept.length ? kept : [{ items: [], first: [0, 0], floats: [] }];
}

function pageForAnchor(pages, block, pos) {
  let best = 0;
  pages.forEach((p, i) => { if (cmpAnchor(p.first, [block, pos]) <= 0) best = i; });
  return best;
}

async function searchBook(book, query, limit = 200) {
  const q = query.trim().toLowerCase(), hits = [];
  if (q.length < 2) return hits;
  for (let ci = 0; ci < book.chapters.length; ci++) {
    const data = await store.loadChapter(book.id, book.chapters[ci].file);
    for (let bi = 0; bi < data.blocks.length; bi++) {
      const block = data.blocks[bi];
      if (!textTypes.includes(block.type)) continue;
      const text = blockText(block), at = text.toLowerCase().indexOf(q);
      if (at >= 0) {
        const snippet = text.slice(Math.max(0, at - 28), at + q.length + 48).replace(/\n/g, " ");
        hits.push({ ci, block: bi, pos: at, label: "…" + snippet + "…", sub: "Ch " + (ci + 1) });
        if (hits.length >= limit) return hits;
      }
    }
  }
  return hits;
}


// =====================================================================================
// PART 3 - APP: fonts, library (HTML), reader (canvas)
// =====================================================================================
const UI_FAMILY = '"Avenir Next", Avenir, "Helvetica Neue", "Segoe UI", system-ui, Helvetica, Arial, sans-serif';
const spacingChoices = [["book", "Book"], ["tight", "Tight"], ["normal", "Normal"], ["roomy", "Roomy"]];
const spacingValues = { tight: 1.25, normal: 1.45, roomy: 1.7 };
const viewChoices = [["full", "Full", "Toolbar always visible"],
  ["calm", "Calm", "Toolbar hidden · tap the middle of the page to show it"],
  ["immersive", "Immersive", "Only the page · tap the middle for menus"]];
const customFontNames = ["Charter", "Iowan Old Style", "Georgia", "Palatino", "Baskerville", "Hoefler Text", "Times New Roman",
  "Cambria", "Avenir Next", "Helvetica Neue", "Gill Sans", "Verdana", "Segoe UI", "Arial", "Liberation Serif", "DejaVu Serif", "DejaVu Sans"];
const coverColors = ["#8c3b32", "#2f4d6a", "#3e6350", "#5a4372", "#8a6a3a", "#475158"];

const $ = id => document.getElementById(id);
const uf = (size, weight) => `${weight === "bold" ? "bold " : ""}${size}px ${UI_FAMILY}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const theme = () => themes[state.settings.theme];

// ---------- fonts ----------
const measureCtx = document.createElement("canvas").getContext("2d");
const fontTools = {
  installedCache: new Map(), familyCache: new Map(), measureCache: new Map(), metricCache: new Map(),
  reset() { this.installedCache.clear(); this.familyCache.clear(); this.measureCache.clear(); this.metricCache.clear(); },
  isInstalled(name) {
    const key = name.toLowerCase();
    if (!this.installedCache.has(key)) {
      const sample = "mmmmmmmmmmlliWW@";
      let found = false;
      for (const generic of ["monospace", "serif", "sans-serif"]) {
        measureCtx.font = `72px ${generic}`;
        const w0 = measureCtx.measureText(sample).width;
        measureCtx.font = `72px "${name}", ${generic}`;
        if (measureCtx.measureText(sample).width !== w0) { found = true; break; }
      }
      this.installedCache.set(key, found);
    }
    return this.installedCache.get(key);
  },
  quoted(name, cls) { return `"${name}", ${genericCss[cls]}`; },
  pickDefault(cls) {
    const lists = {
      serif: ["Charter", "Iowan Old Style", "Georgia", "Palatino", "Times New Roman", "DejaVu Serif", "Liberation Serif"],
      sans: ["Avenir Next", "Helvetica Neue", "Segoe UI", "Helvetica", "Arial", "DejaVu Sans"],
      mono: ["Menlo", "Monaco", "Consolas", "Courier New", "DejaVu Sans Mono"],
      script: ["Snell Roundhand", "Apple Chancery", "Zapfino", "Segoe Script", "Brush Script MT"],
    };
    for (const n of lists[cls]) if (this.isInstalled(n)) return this.quoted(n, cls);
    return cls === "script" ? this.pickDefault("serif") : genericCss[cls];
  },
  classify(raw) {
    let guess = null;
    for (const name of (raw || "").split(",").map(n => n.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean)) {
      const low = name.toLowerCase();
      if (genericClasses[low]) { guess = guess || genericClasses[low]; continue; }
      const cls = hintClass(low);
      if (this.isInstalled(name)) return { css: this.quoted(name, cls || "serif"), cls: cls || "serif" };   // that exact font exists here
      guess = guess || cls;
    }
    const cls = guess || "serif";
    return { css: this.pickDefault(cls), cls };
  },
  resolve(raw) {
    const mode = state.settings.fontMode, key = mode + "\u0001" + raw;
    if (!this.familyCache.has(key)) {
      const r = this.classify(raw);
      let css = r.css;
      if (mode !== "book" && r.cls !== "mono") css = this.custom(mode);
      this.familyCache.set(key, css);
    }
    return this.familyCache.get(key);
  },
  custom(name) {
    if (name === "serif" || name === "sans-serif") return name;
    return this.quoted(name, hintClass(name.toLowerCase()) || "serif");
  },
  customList() {
    const list = [["serif", "System Serif"], ["sans-serif", "System Sans"]];
    for (const n of customFontNames) if (this.isInstalled(n)) list.push([n, n]);
    return list;
  },
  fontString(spec) { return `${spec[3] ? "italic " : ""}${spec[2] ? "bold " : ""}${spec[1]}px ${spec[0]}`; },
  measure(spec, text) {
    const key = specKey(spec) + "\u0001" + text;
    let w = this.measureCache.get(key);
    if (w === undefined) {
      if (this.measureCache.size > 250000) this.measureCache.clear();
      measureCtx.font = this.fontString(spec);
      w = measureCtx.measureText(text).width;
      this.measureCache.set(key, w);
    }
    return w;
  },
  metrics(spec) {
    const key = specKey(spec);
    if (!this.metricCache.has(key)) {
      measureCtx.font = this.fontString(spec);
      const m = measureCtx.measureText("Hgxy");
      const a = m.fontBoundingBoxAscent, d = m.fontBoundingBoxDescent;
      this.metricCache.set(key, [a || spec[1] * 0.85, d || spec[1] * 0.25]);
    }
    return this.metricCache.get(key);
  },
};

// ---------- images (they must be loaded before a chapter can be laid out) ----------
const images = new Map();
function loadImage(bookId, src) {
  const key = bookId + "/" + src;
  if (!images.has(key)) {
    images.set(key, new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve({ img, w: img.naturalWidth, h: img.naturalHeight });
      img.onerror = () => resolve(null);
      img.src = store.assetUrl(bookId, src);
    }).then(info => { images.set(key, info); return info; }));
  }
  return Promise.resolve(images.get(key));
}
function imageInfo(bookId, src) { const v = images.get(bookId + "/" + src); return v && !(v instanceof Promise) ? v : null; }

// ---------- the app ----------
const R = {
  view: null, book: null, mode: "page", layouts: {}, ci: 0, pi: 0, highlight: "", gen: 0,
  animating: false, toolbarShown: true, listKind: "contents", listPage: 0, results: [], resultQuery: "", hits: [], toolbarHits: [],
  bmp: null, toastMsg: "", saveTimer: null, resizeTimer: null, knownIds: new Set(), books: [], sections: [], wheelAcc: 0, lastWheel: 0, pressed: null,
  geom: null, env: null, dpr: 1,

  canvas: null, ctx: null,

  // ----- theme -----
  applyTheme() {
    const t = theme(), root = document.documentElement.style;
    for (const k of ["bg", "ink", "muted", "accent", "line", "card"]) root.setProperty("--" + k, t[k]);
    document.querySelector('meta[name="theme-color"]').setAttribute("content", t.bg);
    $("themeBtn").textContent = state.settings.theme[0].toUpperCase() + state.settings.theme.slice(1);
  },
  setTheme(name) {
    state.settings.theme = name; state.save(); this.applyTheme();
    if (this.view === "library") this.renderShelf();
    else if (this.view === "reader") { this.bmp = this.mode === "page" ? this.renderPage(this.ci, this.pi) : null; this.redraw(); if (!$("sheetWrap").hidden) this.buildSheet(); }
  },
  cycleTheme() { this.setTheme(themeNames[(themeNames.indexOf(state.settings.theme) + 1) % themeNames.length]); },

  // ----- library -----
  async showLibrary(fromPop) {
    if (!fromPop && location.hash === "#reading") { history.back(); return; }
    this.saveProgress();
    this.closeSheet(); this.closeSearch();
    this.view = "library"; this.book = null; this.gen++;
    $("page").hidden = true; $("library").hidden = false;
    this.applyTheme();
    await this.reloadLibrary(true);
  },
  async reloadLibrary(first) {
    const { books, sections } = await store.loadLibrary();
    this.sections = sections;
    const newOnes = books.filter(b => !this.knownIds.has(b.id));
    if (!first && newOnes.length) this.toast(`New on the shelf: ${newOnes[0].title}`);
    this.knownIds = new Set(books.map(b => b.id));
    this.books = books;
    if (this.view === "library") this.renderShelf();
    else if (this.book && !this.knownIds.has(this.book.id) && books.length) this.showLibrary();
  },
  hashColor(id) { let h = 5381; for (const ch of id) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0; return coverColors[h % coverColors.length]; },
  renderShelf() {
    const shelf = $("shelf"); shelf.textContent = "";
    const recent = this.books.filter(b => state.book(b.id).lastOpened > 0 && state.book(b.id).percent < 100);
    const cont = $("continueBtn");
    if (recent.length) {
      const latest = recent.reduce((a, b) => state.book(a.id).lastOpened >= state.book(b.id).lastOpened ? a : b);
      cont.hidden = false; cont.textContent = `Continue reading  ·  ${latest.title}  ·  ${state.book(latest.id).percent}%`;
      cont.onclick = () => this.openBook(latest.id);
    } else cont.hidden = true;
    if (!this.books.length) {
      const p = document.createElement("p"); p.className = "empty";
      p.innerHTML = "Nothing on the shelf yet.<br>Add an EPUB on the Admin page.";
      shelf.append(p); return;
    }
    const groups = this.sections.map(sec => ({ name: sec.name, books: this.books.filter(b => b.section === sec.id) }));
    const loose = this.books.filter(b => !this.sections.some(sec => sec.id === b.section));
    if (loose.length) groups.push({ name: "Other", books: loose });
    for (const group of groups) {
      if (!group.books.length) continue;
      const h = document.createElement("div"); h.className = "year"; h.textContent = group.name;
      const rule = document.createElement("div"); rule.className = "rule";
      const grid = document.createElement("div"); grid.className = "grid";
      for (const b of group.books.sort((a, c) => (c.addedOn || 0) - (a.addedOn || 0))) {
        const cell = document.createElement("button"); cell.className = "book";
        const cover = document.createElement("div"); cover.className = "cover";
        const plain = () => {
          cover.className = "cover plain"; cover.style.background = this.hashColor(b.id); cover.textContent = "";
          const t = document.createElement("b"); t.textContent = b.title; const a = document.createElement("i"); a.textContent = b.author;
          cover.append(t, a);
        };
        if (b.cover) { const img = new Image(); img.alt = ""; img.onerror = plain; img.src = store.assetUrl(b.id, b.cover); cover.append(img); } else plain();
        const bar = document.createElement("div"); bar.className = "bar";
        const pct = state.book(b.id).percent;
        bar.innerHTML = pct ? `<span style="width:${pct}%"></span>` : "";
        const t = document.createElement("div"); t.className = "t"; t.textContent = b.title;
        const a = document.createElement("div"); a.className = "a"; a.textContent = b.author;
        cell.append(cover, bar, t, a);
        cell.onclick = () => this.openBook(b.id);
        grid.append(cell);
      }
      shelf.append(h, rule, grid);
    }
  },

  // ----- opening a book -----
  async openBook(id) {
    const book = await store.loadBook(id);
    if (!book || !book.chapters || !book.chapters.length) { this.toast("Couldn't open that book."); return; }
    this.saveProgress();
    for (const f of book.fonts || []) {                         // the book's own embedded fonts, real ones, on the web
      try {
        const face = new FontFace(f.family, `url(${store.assetUrl(id, f.file)})`, { weight: String(f.weight || "normal"), style: f.style || "normal" });
        await face.load(); document.fonts.add(face);
      } catch (e) { /* fall back to the closest font */ }
    }
    fontTools.reset();
    this.view = "reader"; this.book = book; this.mode = "page"; this.layouts = {}; this.gen++;
    this.highlight = ""; this.animating = false; this.toolbarShown = true; this.bmp = null;
    const st = state.book(id); st.lastOpened = Date.now() / 1000;
    $("library").hidden = true; $("page").hidden = false;
    if (location.hash !== "#reading") history.pushState({ reading: true }, "", "#reading");
    this.applyTheme();
    this.fitCanvas(); this.computeEnv();
    const ci = Math.min(st.chapter, book.chapters.length - 1);
    const pages = await this.ensureChapter(ci);
    await this.showPage(ci, pageForAnchor(pages, st.block, st.pos));
    this.startBackgroundLayout();
    if (state.settings.viewMode !== "full") setTimeout(() => this.autoHideToolbar(), 2600);
  },

  fitCanvas() {
    const c = this.canvas = $("page");
    this.dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = window.innerWidth, h = window.innerHeight;
    c.width = Math.round(w * this.dpr); c.height = Math.round(h * this.dpr);
    this.ctx = c.getContext("2d");
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  },
  computeEnv() {
    const cw = window.innerWidth, ch = window.innerHeight, base = state.settings.fontSize;
    const narrow = cw < 640, side = narrow ? 26 : 56, top = narrow ? 54 : 64, bottom = narrow ? 52 : 58;
    const textW = Math.max(Math.min(220, cw - 2 * side), Math.min(cw - 2 * side, base * 34));
    this.geom = { cw, ch, left: (cw - textW) / 2, top, width: textW, height: Math.max(140, ch - top - bottom) };
    this.env = {
      canvasW: cw, canvasH: ch, left: this.geom.left, top, width: textW, height: this.geom.height, baseSize: base,
      resolveFamily: raw => fontTools.resolve(raw), measure: (s, t) => fontTools.measure(s, t), metrics: s => fontTools.metrics(s),
      imageBox: (src, maxW, maxH) => {
        const info = imageInfo(this.book.id, src); if (!info) return null;
        const scale = Math.min(1, maxW / info.w, maxH / info.h);
        return [Math.max(1, Math.floor(info.w * scale)), Math.max(1, Math.floor(info.h * scale))];
      },
      lineFactor: st => {
        const mode = state.settings.lineSpacing;
        const f = mode === "book" ? (st.lh || 1.4) : spacingValues[mode];
        return Math.max(1.1, Math.min(2.4, f));
      },
    };
  },
  async ensureChapter(ci) {
    if (this.layouts[ci]) return this.layouts[ci];
    const gen = this.gen, book = this.book;
    const data = await store.loadChapter(book.id, book.chapters[ci].file);
    await Promise.all(data.blocks.filter(b => b.type === "img").map(b => loadImage(book.id, b.src)));
    if (gen !== this.gen || book !== this.book) return this.ensureChapter(ci);       // settings changed meanwhile: lay out again
    if (!this.layouts[ci]) this.layouts[ci] = layoutChapter(data.blocks, this.env);
    return this.layouts[ci];
  },
  async relayout() {
    if (this.view !== "reader") return;
    const anchor = this.layouts[this.ci] ? this.layouts[this.ci][Math.min(this.pi, this.layouts[this.ci].length - 1)].first : [0, 0];
    this.layouts = {}; this.gen++;
    this.fitCanvas(); this.computeEnv();
    if (this.mode === "list") { this.drawList(); }
    else { const pages = await this.ensureChapter(this.ci); await this.showPage(this.ci, pageForAnchor(pages, anchor[0], anchor[1])); }
    this.startBackgroundLayout();
  },
  async startBackgroundLayout() {
    const gen = this.gen, book = this.book;
    for (let ci = 0; ci < book.chapters.length; ci++) {
      if (gen !== this.gen) return;
      if (!this.layouts[ci]) { await this.ensureChapter(ci); await sleep(8); }
    }
    if (gen === this.gen && this.mode === "page" && !this.animating) { this.bmp = this.renderPage(this.ci, this.pi); this.redraw(); }
  },
  totalPages() {
    if (Object.keys(this.layouts).length < this.book.chapters.length) return null;
    return Object.values(this.layouts).reduce((n, p) => n + p.length, 0);
  },
  chapterStartPage(ci) {
    if (this.totalPages() === null) return null;
    let n = 0; for (let c = 0; c < ci; c++) n += this.layouts[c].length;
    return n + 1;
  },
  percentNow() {
    const chapters = this.book.chapters;
    const total = chapters.reduce((n, c) => n + (c.words || 0), 0) || 1;
    const before = chapters.slice(0, this.ci).reduce((n, c) => n + (c.words || 0), 0);
    const pages = this.layouts[this.ci] || [0];
    return Math.min(100, Math.round(100 * (before + (chapters[this.ci].words || 0) * this.pi / pages.length) / total));
  },

  // ----- drawing a page into its own bitmap, then showing bitmaps -----
  newBitmap() {
    const b = document.createElement("canvas");
    b.width = Math.round(this.geom.cw * this.dpr); b.height = Math.round(this.geom.ch * this.dpr);
    const g = b.getContext("2d"); g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    return [b, g];
  },
  renderPage(ci, pi) {
    const [bmp, g] = this.newBitmap(), t = theme(), geom = this.geom;
    const pages = this.layouts[ci], page = pages[Math.min(pi, pages.length - 1)];
    g.fillStyle = t.bg; g.fillRect(0, 0, geom.cw, geom.ch);
    const q = this.highlight.toLowerCase();
    g.textBaseline = "alphabetic";
    for (const it of page.items) {
      const x = geom.left + it.x, y = geom.top + it.y;
      if (it.kind === "t") {
        if (q && it.t.toLowerCase().includes(q)) { g.fillStyle = t.hit; g.fillRect(x - 1, y - it.a, it.w + 2, it.a + it.d); }
        g.font = fontTools.fontString(it.spec); g.fillStyle = t.ink; g.fillText(it.t, x, y);
      } else if (it.kind === "img") {
        const info = imageInfo(this.book.id, it.src);
        if (info) g.drawImage(info.img, x, y, it.w, it.h);
      } else if (it.kind === "rule") {
        g.strokeStyle = t.line; g.beginPath(); g.moveTo(x, y); g.lineTo(x + it.w, y); g.stroke();
      }
    }
    return bmp;
  },
  drawChrome() {
    /* Header, footer, progress line and bookmark ribbon stay fixed on screen; only their contents update. */
    const g = this.ctx, t = theme(), geom = this.geom, ci = this.ci, pi = this.pi;
    const pages = this.layouts[ci];
    if (!pages || this.mode !== "page" || pages[Math.min(pi, pages.length - 1)].cover) return;
    if (state.settings.viewMode !== "immersive") {
      g.textAlign = "center"; g.fillStyle = t.muted; g.font = uf(11);
      g.fillText(this.book.chapters[ci].title, geom.cw / 2, 34);
      const total = this.totalPages(), here = this.chapterStartPage(ci);
      const label = total ? `${here + pi} of ${total}` : `Chapter ${ci + 1} of ${this.book.chapters.length}`;
      g.fillText(label, geom.cw / 2, geom.ch - 22);
      g.textAlign = "left";
      g.strokeStyle = t.accent; g.lineWidth = 2; g.beginPath();
      g.moveTo(0, geom.ch - 1); g.lineTo(geom.cw * this.percentNow() / 100, geom.ch - 1); g.stroke(); g.lineWidth = 1;
    }
    if (this.isBookmarked(ci, pi)) {
      const x = geom.cw - 52; g.fillStyle = t.accent; g.beginPath();
      g.moveTo(x, 0); g.lineTo(x + 18, 0); g.lineTo(x + 18, 32); g.lineTo(x + 9, 24); g.lineTo(x, 32); g.closePath(); g.fill();
    }
  },
  redraw() {
    const g = this.ctx, t = theme(), geom = this.geom;
    if (!g || this.view !== "reader") return;
    if (this.mode === "list") { this.drawList(); return; }
    g.fillStyle = t.bg; g.fillRect(0, 0, geom.cw, geom.ch);
    if (this.bmp) g.drawImage(this.bmp, 0, 0, geom.cw, geom.ch);
    this.drawOverlays();
  },
  drawOverlays() {
    this.drawChrome();
    this.drawToolbar();
    if (this.toastMsg) this.drawToast();
  },
  toolbarVisible() { return this.mode === "page" && (state.settings.viewMode === "full" || this.toolbarShown); },
  drawToolbar() {
    this.toolbarHits = [];
    if (!this.toolbarVisible()) return;
    const g = this.ctx, t = theme(), w = this.geom.cw;
    g.fillStyle = t.bg; g.fillRect(0, 0, w, 47);
    g.strokeStyle = t.line; g.beginPath(); g.moveTo(0, 46.5); g.lineTo(w, 46.5); g.stroke();
    g.textBaseline = "middle"; g.fillStyle = t.ink;
    let right = [["Contents", () => this.showList("contents")], ["Bookmark", () => this.toggleBookmark()], ["Search", () => this.openSearch()], ["Aa", () => this.openSheet()]];
    let gap = 22, size = 13, left = "‹  Library";
    g.font = uf(size, "bold");
    const need = () => g.measureText(left).width + 14 + right.reduce((n, r) => n + g.measureText(r[0]).width + gap, 0) + 14;
    if (need() > w) { right[1][0] = "Mark"; gap = 16; if (need() > w) { size = 12; gap = 13; g.font = uf(size, "bold"); left = "‹ Library"; } }
    g.textAlign = "left"; g.fillText(left, 14, 24);
    this.toolbarHits.push([4, 14 + g.measureText(left).width + 10, () => this.showLibrary()]);
    g.textAlign = "right";
    let x = w - 14;
    for (const [label, action] of right.reverse()) {
      const tw = g.measureText(label).width;
      g.fillText(label, x, 24);
      this.toolbarHits.push([x - tw - 10, x + 10, action]);
      x -= tw + gap;
    }
    g.textAlign = "left"; g.textBaseline = "alphabetic";
  },
  toolbarTap(x, y) {
    if (y >= 47 || !this.toolbarVisible()) return false;
    for (const [x0, x1, action] of this.toolbarHits) if (x >= x0 && x <= x1) { action(); break; }
    return true;
  },
  drawToast() {
    const g = this.ctx, t = theme(), geom = this.geom;
    g.font = uf(12, "bold"); g.textAlign = "center"; g.textBaseline = "middle";
    const w = g.measureText(this.toastMsg).width + 36, y = geom.ch - 40;
    g.fillStyle = t.ink; g.fillRect(geom.cw / 2 - w / 2, y - 16, w, 32);
    g.fillStyle = t.bg; g.fillText(this.toastMsg, geom.cw / 2, y);
    g.textAlign = "left"; g.textBaseline = "alphabetic";
  },
  toast(message) {
    if (this.view === "reader") {
      this.toastMsg = message; this.redraw();
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => { this.toastMsg = ""; this.redraw(); }, 3200);
    } else {
      const el = $("toast"); el.textContent = message; el.hidden = false;
      clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
    }
  },
  toggleToolbar() {
    if (state.settings.viewMode === "full") return;
    this.toolbarShown = !this.toolbarShown; this.redraw();
  },
  autoHideToolbar() {
    if (this.view === "reader" && state.settings.viewMode !== "full" && this.mode === "page") { this.toolbarShown = false; this.redraw(); }
  },

  // ----- showing and turning pages -----
  async showPage(ci, pi, direction = 0) {
    const pages = await this.ensureChapter(ci);
    pi = Math.max(0, Math.min(pi, pages.length - 1));
    this.ci = ci; this.pi = pi;
    const next = this.renderPage(ci, pi);
    if (direction && !this.animating && this.bmp) {
      const old = this.bmp, g = this.ctx, geom = this.geom, t = theme();
      this.animating = true;
      await new Promise(resolve => {
        const start = performance.now(), dur = 220;
        let finished = false;
        const finish = () => { if (finished) return; finished = true; resolve(); };
        const step = now => {
          const p = Math.min(1, (now - start) / dur), d = geom.cw * (1 - Math.pow(1 - p, 2));
          g.fillStyle = t.bg; g.fillRect(0, 0, geom.cw, geom.ch);
          g.drawImage(old, -direction * d, 0, geom.cw, geom.ch);
          g.drawImage(next, direction * geom.cw - direction * d, 0, geom.cw, geom.ch);
          this.drawChrome();                       // fixed in place, already showing the new page's numbers
          this.drawToolbar();
          if (p < 1) requestAnimationFrame(step); else finish();
        };
        requestAnimationFrame(step);
        setTimeout(finish, dur + 500);
      });
      this.animating = false;
    }
    this.bmp = next; this.redraw(); this.scheduleSave();
  },
  async turn(direction) {
    if (this.view !== "reader") return;
    if (this.mode === "list") { this.listTurn(direction); return; }
    if (this.animating || this.turning) return;
    this.turning = true;
    try {
      const pages = await this.ensureChapter(this.ci);
      let target = null;
      if (direction > 0) {
        if (this.pi + 1 < pages.length) target = [this.ci, this.pi + 1];
        else if (this.ci + 1 < this.book.chapters.length) target = [this.ci + 1, 0];
      } else if (this.pi > 0) target = [this.ci, this.pi - 1];
      else if (this.ci > 0) target = [this.ci - 1, (await this.ensureChapter(this.ci - 1)).length - 1];
      if (!target) return;
      this.highlight = "";
      if (state.settings.viewMode !== "full") this.toolbarShown = false;
      await this.showPage(target[0], target[1], direction);
    } finally { this.turning = false; }
  },

  // ----- input -----
  onPointerDown(e) {
    this.pressed = [e.clientX, e.clientY]; this.dragging = false; this.samples = [[performance.now(), e.clientY]];
    if (this.mode === "list") { this.stopMomentum(); this.lastY = e.clientY; try { this.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ok */ } }
  },
  onPointerMove(e) {
    if (!this.pressed || this.mode !== "list" || this.view !== "reader") return;
    if (!this.dragging && Math.abs(e.clientY - this.pressed[1]) > 8) this.dragging = true;
    if (!this.dragging) return;
    this.listScrollBy(this.lastY - e.clientY);
    this.lastY = e.clientY;
    const now = performance.now(); this.samples.push([now, e.clientY]);
    this.samples = this.samples.filter(p => now - p[0] < 100);
  },
  onPointerUp(e) {
    if (this.view !== "reader" || !this.pressed) return;
    const [x0, y0] = this.pressed; this.pressed = null;
    if (this.mode === "list") {
      if (this.dragging) {
        this.dragging = false;
        const first = this.samples[0], last = this.samples[this.samples.length - 1];
        if (first && last && last[0] > first[0]) this.startMomentum((first[1] - last[1]) / (last[0] - first[0]));
        return;
      }
      this.onTap(e.clientX, e.clientY); return;
    }
    const dx = e.clientX - x0, dy = e.clientY - y0;
    if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.2) this.turn(dx < 0 ? 1 : -1);
    else if (Math.abs(dy) >= 70 && Math.abs(dy) > Math.abs(dx) * 1.2 && this.mode === "page") this.turn(dy < 0 ? 1 : -1);
    else if (Math.abs(dx) < 12 && Math.abs(dy) < 12) this.onTap(e.clientX, e.clientY);
  },
  onTap(x, y) {
    if (this.mode === "list") {
      for (const [x0, y0, x1, y1, action] of this.hits) if (x >= x0 && x <= x1 && y >= y0 && y <= y1) { action(); return; }
      return;
    }
    if (this.toolbarTap(x, y)) return;
    const w = this.geom.cw;
    if (x < w * 0.28) this.turn(-1); else if (x > w * 0.72) this.turn(1); else this.toggleToolbar();
  },
  onWheel(e) {
    if (this.view !== "reader") return;
    e.preventDefault();
    if (this.mode === "list") { this.stopMomentum(); this.listScrollBy(e.deltaY); return; }
    const now = performance.now();
    if (now - this.lastWheel < 500) { this.wheelAcc = 0; return; }
    this.wheelAcc += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY);
    if (Math.abs(this.wheelAcc) >= 40) { const dir = this.wheelAcc > 0 ? 1 : -1; this.wheelAcc = 0; this.lastWheel = now; this.turn(dir); }
  },
  onKey(e) {
    if (e.target && ["INPUT", "TEXTAREA"].includes(e.target.tagName)) { if (e.key === "Escape") this.onEscape(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (this.view !== "reader") return;
    const map = { ArrowRight: 1, ArrowDown: 1, " ": 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 };
    if (map[e.key] && this.mode === "list") {
      e.preventDefault();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") this.listScrollBy(map[e.key] * 52); else this.listTurn(map[e.key]);
    } else if (map[e.key]) { e.preventDefault(); this.turn(map[e.key]); }
    else if (e.key === "Escape") this.onEscape();
    else if (e.key === "m") this.toggleToolbar();
  },
  onEscape() {
    if (!$("searchWrap").hidden) this.closeSearch();
    else if (!$("sheetWrap").hidden) this.closeSheet();
    else if (this.view !== "reader") return;
    else if (this.mode === "list") this.closeList();
    else this.showLibrary();
  },

  // ----- bookmarks -----
  isBookmarked(ci, pi) {
    const pages = this.layouts[ci]; if (!pages) return false;
    return state.book(this.book.id).bookmarks.some(m => m.chapter === ci && pageForAnchor(pages, m.block, m.pos) === pi);
  },
  toggleBookmark() {
    const marks = state.book(this.book.id).bookmarks, pages = this.layouts[this.ci];
    const mine = marks.filter(m => m.chapter === this.ci && pageForAnchor(pages, m.block, m.pos) === this.pi);
    if (mine.length) {
      mine.forEach(m => marks.splice(marks.indexOf(m), 1));
      this.toast("Bookmark removed");
    } else {
      const words = pages[this.pi].items.filter(i => i.kind === "t").map(i => i.t).slice(0, 8);
      const first = pages[this.pi].first;
      marks.push({ chapter: this.ci, block: first[0], pos: first[1], label: words.join(" ").slice(0, 60) || "Page" });
      this.toast("Bookmarked");
    }
    state.save();
    this.bmp = this.renderPage(this.ci, this.pi); this.redraw();
  },

  // ----- paged lists: contents / bookmarks / search results (tap to turn, no scrolling) -----
  listItems() {
    if (this.listKind === "contents") return this.book.chapters.map((ch, i) => {
      const start = this.chapterStartPage(i);
      return { label: ch.title, sub: start ? String(start) : "", ci: i, block: 0, pos: 0, current: i === this.ci };
    });
    if (this.listKind === "marks") return state.book(this.book.id).bookmarks.map(m => ({ label: `Ch ${m.chapter + 1}  ·  ${m.label}`, sub: "✕", ci: m.chapter, block: m.block, pos: m.pos, mark: m }));
    return this.results;
  },
  listView() { return { top: 86, bottom: this.geom.ch - 8 }; },
  showList(kind, startAtCurrent = true) {
    this.mode = "list"; this.listKind = kind; this.listScroll = 0; this.stopMomentum();
    if (kind === "contents" && startAtCurrent) {
      const v = this.listView();
      this.listScroll = Math.max(0, this.ci * 52 - (v.bottom - v.top) / 2 + 26);     // current chapter near the middle
    }
    this.drawList();
  },
  drawList() {
    const g = this.ctx, t = theme(), cw = this.geom.cw, ch = this.geom.ch, rowH = 52;
    g.fillStyle = t.bg; g.fillRect(0, 0, cw, ch);
    const pad = Math.max(24, Math.floor((cw - 680) / 2));
    this.hits = [];
    const items = this.listItems(), view = this.listView(), viewH = view.bottom - view.top;
    const maxScroll = Math.max(0, items.length * rowH + 20 - viewH);
    this.listScroll = Math.max(0, Math.min(this.listScroll || 0, maxScroll));

    // rows (clipped under the header)
    g.save(); g.beginPath(); g.rect(0, view.top, cw, viewH); g.clip();
    g.textBaseline = "middle";
    items.forEach((item, r) => {
      const y = view.top + r * rowH - this.listScroll;
      if (y + rowH < view.top || y > view.bottom) return;
      g.textAlign = "left"; g.font = uf(16, item.current ? "bold" : "normal"); g.fillStyle = item.current ? t.accent : t.ink;
      g.fillText(this.fitText(item.label, cw - 2 * pad - 90), pad, y + rowH / 2);
      if (item.sub) { g.textAlign = "right"; g.font = uf(13); g.fillStyle = t.muted; g.fillText(item.sub, cw - pad, y + rowH / 2); }
      g.strokeStyle = t.line; g.beginPath(); g.moveTo(pad, y + rowH - 0.5); g.lineTo(cw - pad, y + rowH - 0.5); g.stroke();
      const y0 = Math.max(y, view.top), y1 = Math.min(y + rowH, view.bottom);
      if (item.mark) {
        this.hits.push([cw - pad - 50, y0, cw - pad, y1, () => this.removeMark(item.mark)]);
        this.hits.push([pad, y0, cw - pad - 50, y1, () => this.pickItem(item)]);
      } else this.hits.push([pad, y0, cw - pad, y1, () => this.pickItem(item)]);
    });
    if (!items.length) {
      const msg = { contents: ["No chapters."], marks: ["No bookmarks yet.", "Tap Bookmark while reading."], results: ["No matches."] }[this.listKind];
      g.textAlign = "left"; g.font = uf(15); g.fillStyle = t.muted; g.textBaseline = "alphabetic";
      msg.forEach((line, i) => g.fillText(line, pad, view.top + 40 + i * 24));
    }
    g.restore();
    if (maxScroll > 0) {                                   // thin scroll indicator
      const barH = Math.max(30, viewH * viewH / (items.length * rowH + 20));
      const barY = view.top + (viewH - barH) * (this.listScroll / maxScroll);
      g.fillStyle = t.line; g.fillRect(cw - 5, barY, 3, barH);
    }

    // fixed header
    g.fillStyle = t.bg; g.fillRect(0, 0, cw, 85);
    const titles = { contents: "Contents", marks: "Bookmarks", results: "Search results" };
    g.textBaseline = "middle"; g.textAlign = "left"; g.fillStyle = t.ink; g.font = uf(cw < 520 ? 20 : 24, "bold");
    g.fillText(titles[this.listKind], pad, 50);
    let x = cw - pad;
    const tabs = [["close", "Close"], ["marks", "Bookmarks"], ["contents", "Contents"]];
    if (this.results.length) tabs.splice(1, 0, ["results", "Results"]);
    g.textAlign = "right";
    const gapTabs = cw < 520 ? 16 : 28;
    for (const [key, label] of tabs) {
      const active = key === this.listKind;
      g.font = uf(13, active || key === "close" ? "bold" : "normal");
      g.fillStyle = key === "close" ? t.accent : (active ? t.ink : t.muted);
      const w = g.measureText(label).width;
      g.fillText(label, x, 50);
      this.hits.push([x - w - 8, 20, x + 8, 80, key === "close" ? () => this.closeList() : () => this.showList(key, false)]);
      x -= w + gapTabs;
    }
    g.strokeStyle = t.line; g.beginPath(); g.moveTo(pad, 84.5); g.lineTo(cw - pad, 84.5); g.stroke();
    g.textAlign = "left"; g.textBaseline = "alphabetic";
    if (this.toastMsg) this.drawToast();
  },
  listScrollBy(dy) { this.listScroll = (this.listScroll || 0) + dy; this.drawList(); },
  stopMomentum() { this.momentum = null; },
  startMomentum(velocity) {                              // velocity in px per ms; the list keeps gliding, then settles
    if (Math.abs(velocity) < 0.05) return;
    const token = this.momentum = { v: velocity, last: performance.now() };
    const step = now => {
      if (this.momentum !== token || this.mode !== "list") return;
      const dt = Math.min(40, now - token.last); token.last = now;
      const before = this.listScroll;
      this.listScrollBy(token.v * dt);
      token.v *= Math.pow(0.94, dt / 16);
      if (Math.abs(token.v) > 0.02 && this.listScroll !== before) requestAnimationFrame(step); else this.momentum = null;
    };
    requestAnimationFrame(step);
  },
  fitText(text, maxW) {
    const g = this.ctx;
    if (g.measureText(text).width <= maxW) return text;
    while (text && g.measureText(text + "…").width > maxW) text = text.slice(0, -1);
    return text + "…";
  },
  listTurn(direction) { const v = this.listView(); this.stopMomentum(); this.listScrollBy(direction * (v.bottom - v.top) * 0.85); },
  pickItem(item) { this.highlight = this.listKind === "results" ? this.resultQuery : ""; this.jumpTo(item.ci, item.block, item.pos); },
  removeMark(mark) {
    const marks = state.book(this.book.id).bookmarks; marks.splice(marks.indexOf(mark), 1); state.save(); this.drawList();
  },
  closeList() { this.jumpTo(this.ci, ...this.layouts[this.ci][Math.min(this.pi, this.layouts[this.ci].length - 1)].first); },
  async jumpTo(ci, block, pos) {
    /* Skipping somewhere refreshes the whole screen at the new spot. */
    const pages = await this.ensureChapter(ci);
    this.mode = "page"; this.bmp = null;
    this.toolbarShown = state.settings.viewMode === "full";
    await this.showPage(ci, pageForAnchor(pages, block, pos));
  },

  // ----- search -----
  openSearch() {
    $("searchWrap").hidden = false; $("searchInput").value = ""; $("searchInfo").textContent = "Type a word, then tap Search";
    $("searchInput").focus();                     // inside the tap, so iPhones/iPads raise the keyboard
    setTimeout(() => $("searchInput").focus(), 60);
  },
  closeSearch() { $("searchWrap").hidden = true; $("searchInput").blur(); },
  async runSearch(e) {
    e.preventDefault();
    $("searchInput").blur();
    const query = $("searchInput").value.trim();
    $("searchInfo").textContent = "Searching…";
    const hits = await searchBook(this.book, query);
    if (!hits.length) { $("searchInfo").textContent = query.length > 1 ? "No matches" : "Type at least two letters"; return; }
    this.results = hits; this.resultQuery = query;
    this.closeSearch(); this.showList("results");
  },

  // ----- appearance panel -----
  openSheet() { this.buildSheet(); $("sheetWrap").hidden = false; },
  closeSheet() { $("sheetWrap").hidden = true; },
  chips(items, current, command, fontFor) {
    const row = document.createElement("div"); row.className = "chips";
    for (const [value, label] of items) {
      const b = document.createElement("button"); b.className = "chip" + (value === current ? " on" : ""); b.textContent = label;
      if (fontFor) b.style.fontFamily = fontFor(value);
      b.onclick = () => command(value); row.append(b);
    }
    return row;
  },
  buildSheet() {
    const sheet = $("sheet"), s = state.settings; sheet.textContent = "";
    const add = (...nodes) => sheet.append(...nodes);
    const head = (text) => { const h = document.createElement("h3"); h.textContent = text; return h; };
    const note = text => { const p = document.createElement("p"); p.className = "note"; p.textContent = text; return p; };
    const top = document.createElement("div"); top.className = "sheetTop";
    top.innerHTML = "<strong>Appearance</strong>"; const close = document.createElement("button"); close.className = "textBtn accent"; close.style.marginTop = 0;
    close.textContent = "Done"; close.onclick = () => this.closeSheet(); top.append(close);
    add(top, head("Font"));
    add(this.chips([["book", "Book default"], ...fontTools.customList()], s.fontMode, v => this.setSetting("fontMode", v), v => v === "book" ? "" : (v === "serif" || v === "sans-serif" ? v : `"${v}"`)));
    add(note("Book default keeps each book's own typefaces."));
    add(head("Size"));
    const row = document.createElement("div"); row.className = "sizeRow";
    const minus = document.createElement("button"); minus.className = "chip"; minus.textContent = "A−"; minus.onclick = () => this.setSetting("fontSize", Math.max(11, s.fontSize - 1));
    const plus = document.createElement("button"); plus.className = "chip"; plus.textContent = "A+"; plus.onclick = () => this.setSetting("fontSize", Math.min(36, s.fontSize + 1));
    const val = document.createElement("b"); val.textContent = s.fontSize; row.append(minus, val, plus); add(row);
    add(head("Line spacing"), this.chips(spacingChoices, s.lineSpacing, v => this.setSetting("lineSpacing", v)));
    add(head("Theme"), this.chips(themeNames.map(n => [n, n[0].toUpperCase() + n.slice(1)]), s.theme, v => this.setTheme(v)));
    add(head("While reading"), this.chips(viewChoices.map(v => [v[0], v[1]]), s.viewMode, v => this.setViewMode(v)));
    add(note(viewChoices.find(v => v[0] === s.viewMode)[2]));
  },
  setSetting(key, value) {
    state.settings[key] = value; state.save(); fontTools.familyCache.clear();
    this.relayout(); this.buildSheet();
  },
  setViewMode(value) {
    state.settings.viewMode = value; this.toolbarShown = value === "full"; state.save();
    this.bmp = this.mode === "page" ? this.renderPage(this.ci, this.pi) : null; this.redraw(); this.buildSheet();
  },

  // ----- progress -----
  scheduleSave() { clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.saveProgress(), 700); },
  saveProgress() {
    this.saveTimer = null;
    if (this.book && this.view === "reader" && this.layouts[this.ci]) {
      const st = state.book(this.book.id), pages = this.layouts[this.ci], first = pages[Math.min(this.pi, pages.length - 1)].first;
      Object.assign(st, { chapter: this.ci, block: first[0], pos: first[1], percent: this.percentNow(), lastOpened: Date.now() / 1000 });
    }
    state.save();
  },

  // ----- start -----
  init() {
    this.canvas = $("page");
    const c = this.canvas;
    c.addEventListener("pointerdown", e => this.onPointerDown(e));
    c.addEventListener("pointermove", e => this.onPointerMove(e));
    c.addEventListener("pointerup", e => this.onPointerUp(e));
    c.addEventListener("pointercancel", () => { this.pressed = null; this.dragging = false; });
    c.addEventListener("wheel", e => this.onWheel(e), { passive: false });
    document.addEventListener("keydown", e => this.onKey(e));
    $("themeBtn").onclick = () => this.cycleTheme();
    $("searchForm").addEventListener("submit", e => this.runSearch(e));
    $("sheetWrap").addEventListener("pointerdown", e => { if (e.target === $("sheetWrap")) this.closeSheet(); });
    $("searchWrap").addEventListener("pointerdown", e => { if (e.target === $("searchWrap")) this.closeSearch(); });
    window.addEventListener("resize", () => {
      if (this.view !== "reader") return;
      clearTimeout(this.resizeTimer); this.resizeTimer = setTimeout(() => this.relayout(), 220);
    });
    window.addEventListener("popstate", () => { if (this.view === "reader" && location.hash !== "#reading") this.showLibrary(true); });
    window.addEventListener("pagehide", () => this.saveProgress());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.saveProgress(); else if (this.view === "library") this.reloadLibrary(false);
    });
    setInterval(() => { if (!document.hidden && this.view === "library") this.reloadLibrary(false); }, 30000);
    if (location.hash === "#reading") history.replaceState(null, "", location.pathname);
    this.applyTheme();
    this.showLibrary(true);
  },
};
R.init();
