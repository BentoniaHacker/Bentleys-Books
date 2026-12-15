/*
  Bentley's Books - Admin (runs in your browser)
  Drop an EPUB -> it is saved into the repo's inbox/ folder through the GitHub API.
  A GitHub Action then converts it (the same Python converter as the desktop app), updates published/,
  and re-deploys the site. The reader on every device reads that same published/ folder.
*/
"use strict";
const $ = id => document.getElementById(id);
const TOKEN_KEY = "bentleysBooks.adminToken";
const OTHER = "other";
const doneLines = ["Sent. It will be on the shelf in a minute or two.", "Delivered. The library is getting a new book.", "Uploaded. Another one for the library."];

// Which repo is this? https://<owner>.github.io/<repo>/Admin/  ->  owner/repo   (or set it by hand below)
const REPO_OVERRIDE = "";                                  // e.g. "bentoniahacker/Bentleys-Books"
const repoFull = (() => {
  if (REPO_OVERRIDE) return REPO_OVERRIDE;
  const owner = location.hostname.split(".")[0], repo = location.pathname.split("/").filter(Boolean)[0];
  return owner && repo ? `${owner}/${repo}` : "";
})();
const apiBase = `https://api.github.com/repos/${repoFull}`;

const S = { token: localStorage.getItem(TOKEN_KEY) || "", branch: "main", target: "", lib: { sections: [], books: [] }, busyUntil: 0, pollTimer: null, seenStatus: 0 };

function log(message) {
  const el = $("log"), time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  el.textContent += `[${time}] ${message}\n`; el.scrollTop = el.scrollHeight;
}
function say(message) { $("status").textContent = message; }

// ---------- GitHub API ----------
async function gh(path, options = {}) {
  const res = await fetch(apiBase + path, Object.assign({ cache: "no-store" }, options, {
    headers: Object.assign({ Authorization: `Bearer ${S.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, options.headers || {}),
  }));
  return res;
}
function toBase64(buffer) {
  const bytes = new Uint8Array(buffer); let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
async function putFile(path, base64, message) {
  const res = await gh(`/contents/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "PUT", body: JSON.stringify({ message, content: base64, branch: S.branch }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.json().catch(() => ({}))).message || ""}`.trim());
}
async function listDir(path) {
  const res = await gh(`/contents/${path}?ref=${encodeURIComponent(S.branch)}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(String(res.status));
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}
async function readPublishedJson(name) {
  try {                                                       // straight from the repo: no waiting for the website to rebuild
    const res = await gh(`/contents/published/${name}?ref=${encodeURIComponent(S.branch)}`, { headers: { Accept: "application/vnd.github.raw+json" } });
    if (res.ok) return await res.json();
  } catch (e) { /* fall through */ }
  try { const res = await fetch(`../published/${name}?t=${Date.now()}`, { cache: "no-store" }); if (res.ok) return await res.json(); } catch (e) { /* none */ }
  return null;
}

// ---------- sections live in published/library.json ----------
function normalizeLibrary(lib) {
  lib = lib || {}; const books = lib.books || []; let sections = lib.sections;
  if (!Array.isArray(sections)) {                          // an older library: one section per year
    const years = [...new Set(books.map(b => b.year || 0))].sort((a, b) => b - a);
    sections = years.map(y => ({ id: "y" + y, name: y ? String(y) : "Other" }));
    books.forEach(b => { if (b.section === undefined) b.section = "y" + (b.year || 0); });
  }
  return Object.assign({}, lib, { format: 2, sections, books });
}
const fromBase64 = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), c => c.charCodeAt(0)));
async function saveLibrary(mutate, message) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await gh(`/contents/published/library.json?ref=${encodeURIComponent(S.branch)}`);
    let lib = null, sha;
    if (res.ok) { const f = await res.json(); sha = f.sha; try { lib = JSON.parse(fromBase64(f.content)); } catch (e) { lib = null; } }
    lib = normalizeLibrary(lib); mutate(lib); lib.updatedAt = Math.floor(Date.now() / 1000);
    const body = { message, content: toBase64(new TextEncoder().encode(JSON.stringify(lib, null, 1))), branch: S.branch };
    if (sha) body.sha = sha;
    const put = await gh("/contents/published/library.json", { method: "PUT", body: JSON.stringify(body) });
    if (put.ok) { S.lib = lib; return lib; }
    if (put.status !== 409 && put.status !== 422) throw new Error(String(put.status));      // someone saved at the same moment: retry
  }
  throw new Error("Busy, try again");
}
async function edit(mutate, message, saidDone) {
  try { await saveLibrary(mutate, message); renderShelf(0); renderTargets(); say(saidDone || "Saved. The reader updates in about a minute."); log(message); }
  catch (e) { log(`Couldn't save: ${e.message}`); say("Couldn't save that."); }
}
const newId = () => "s" + Math.random().toString(36).slice(2, 8);

// ---------- connect ----------
async function connect(token) {
  S.token = token;
  const res = await gh("");
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new Error("GitHub didn't accept that token for this repo.");
  if (!res.ok) throw new Error(`GitHub said ${res.status}.`);
  const repo = await res.json();
  if (repo.permissions && !repo.permissions.push) throw new Error("That token can only read. Give it Contents: Read and write.");
  S.branch = repo.default_branch || "main";
  localStorage.setItem(TOKEN_KEY, token);
}
function showScreen() {
  const connected = !!S.token && S.connected;
  $("connect").hidden = connected; $("app").hidden = !connected;
  $("repoName").textContent = repoFull || "this repo";
  $("repoLine").textContent = repoFull;
}

// ---------- shelf ----------
async function refresh() {
  S.lib = normalizeLibrary(await readPublishedJson("library.json"));
  const pending = await countPending();
  renderShelf(pending); renderTargets();
  const status = await readPublishedJson("status.json");
  if (status && status.updatedAt > S.seenStatus) {
    if (S.seenStatus) for (const r of status.results) if (r.at >= S.seenStatus) log(`${r.ok ? "✓" : "✗"} ${r.name}: ${r.message}`);
    S.seenStatus = status.updatedAt;
  }
  return pending;
}
async function countPending() {
  try {
    let n = 0;
    for (const entry of await listDir("inbox")) {
      if (entry.type !== "dir") continue;
      n += (await listDir(entry.path)).filter(f => f.name !== ".gitkeep").length;
    }
    return n;
  } catch (e) { return 0; }
}
function renderTargets() {
  const sel = $("targetSel"), keep = S.target; sel.textContent = "";
  for (const sec of S.lib.sections) sel.append(new Option(sec.name, sec.id));
  sel.append(new Option("Other (no section)", OTHER));
  S.target = [...sel.options].some(o => o.value === keep) ? keep : (S.lib.sections[0] ? S.lib.sections[0].id : OTHER);
  sel.value = S.target;
}
function btn(text, onclick, disabled) {
  const b = document.createElement("button"); b.className = "textBtn"; b.textContent = text; b.onclick = onclick; b.disabled = !!disabled; return b;
}
function bookRow(b) {
  const row = document.createElement("div"); row.className = "row";
  const info = document.createElement("div"); info.className = "info";
  info.innerHTML = '<div class="t"></div><div class="m"></div>';
  info.firstChild.textContent = b.title;
  info.lastChild.textContent = `${b.author}  ·  ${b.chapterCount} chapters  ·  ${(b.wordCount || 0).toLocaleString()} words`;
  const sel = document.createElement("select"); sel.setAttribute("aria-label", "Move to section");
  for (const sec of S.lib.sections) sel.append(new Option(sec.name, sec.id));
  sel.append(new Option("Other", OTHER));
  sel.value = S.lib.sections.some(sec => sec.id === b.section) ? b.section : OTHER;
  sel.onchange = () => edit(lib => { const x = lib.books.find(k => k.id === b.id); if (x) x.section = sel.value === OTHER ? "" : sel.value; }, `Moved "${b.title}"`);
  row.append(info, sel, btn("Remove", () => removeBook(b)));
  return row;
}
function renderShelf(pending) {
  const shelf = $("shelf"); shelf.textContent = "";
  if (pending) { const p = document.createElement("div"); p.className = "pending"; p.textContent = `${pending} waiting to be converted…`; shelf.append(p); }
  const { sections, books } = S.lib;
  if (!books.length && !sections.length) { const p = document.createElement("div"); p.className = "empty"; p.textContent = "Nothing on the shelf yet. Make a section, then drop an EPUB."; shelf.append(p); return; }
  sections.forEach((sec, i) => {
    const head = document.createElement("div"); head.className = "sectionHead";
    const name = document.createElement("span"); name.className = "name"; name.textContent = sec.name;
    head.append(name,
      btn("▲", () => moveSection(i, -1), i === 0), btn("▼", () => moveSection(i, 1), i === sections.length - 1),
      btn("Rename", () => renameSection(sec)), btn("Delete", () => deleteSection(sec)));
    const rule = document.createElement("div"); rule.className = "rule"; shelf.append(head, rule);
    const mine = books.filter(b => b.section === sec.id).sort((a, c) => (c.addedOn || 0) - (a.addedOn || 0));
    if (!mine.length) { const n = document.createElement("div"); n.className = "none"; n.textContent = "No books yet"; shelf.append(n); }
    mine.forEach(b => shelf.append(bookRow(b)));
  });
  const loose = books.filter(b => !sections.some(sec => sec.id === b.section));
  if (loose.length) {
    const head = document.createElement("div"); head.className = "sectionHead";
    const name = document.createElement("span"); name.className = "name"; name.textContent = "Other"; head.append(name);
    const rule = document.createElement("div"); rule.className = "rule"; shelf.append(head, rule);
    loose.forEach(b => shelf.append(bookRow(b)));
  }
}

// ---------- actions ----------
function safeName(name) { return name.replace(/\.epub$/i, "").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "book"; }
async function sendCommand(cmd, message) {
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`;
  await putFile(`inbox/_commands/${name}`, btoa(JSON.stringify(cmd)), message);
}
async function uploadFiles(files) {
  const epubs = [...files].filter(f => /\.epub$/i.test(f.name));
  if (!epubs.length) { say("Only .epub files, please."); return; }
  $("bar").hidden = false;
  let sent = 0;
  for (const file of epubs) {
    say(`Uploading ${file.name}…`); log(`Uploading ${file.name}`);
    try {
      const path = `inbox/${S.target || OTHER}/${Date.now()}-${safeName(file.name)}.epub`;
      await putFile(path, toBase64(await file.arrayBuffer()), `Add ${file.name}`);
      sent++; log(`Sent ${file.name}. Converting on GitHub…`);
    } catch (e) { log(`Couldn't upload ${file.name}: ${e.message}`); say(`Couldn't upload ${file.name}.`); }
  }
  $("bar").hidden = !sent;
  if (sent) { say(doneLines[Math.floor(Math.random() * doneLines.length)]); watch(); }
}
function addSection() {
  const name = (prompt("Name for the new section:") || "").trim();
  if (!name) return;
  const id = newId();
  edit(lib => lib.sections.push({ id, name }), `New section "${name}"`).then(() => { S.target = id; $("targetSel").value = id; });
}
function renameSection(sec) {
  const name = (prompt("Rename section:", sec.name) || "").trim();
  if (!name || name === sec.name) return;
  edit(lib => { const x = lib.sections.find(k => k.id === sec.id); if (x) x.name = name; }, `Renamed "${sec.name}" to "${name}"`);
}
function moveSection(i, delta) {
  edit(lib => { const j = i + delta; if (j < 0 || j >= lib.sections.length) return; const [x] = lib.sections.splice(i, 1); lib.sections.splice(j, 0, x); }, "Reordered sections");
}
function deleteSection(sec) {
  const n = S.lib.books.filter(b => b.section === sec.id).length;
  if (!confirm(`Delete the section "${sec.name}"?` + (n ? ` Its ${n} book${n > 1 ? "s" : ""} will move to Other.` : ""))) return;
  edit(lib => { lib.sections = lib.sections.filter(k => k.id !== sec.id); lib.books.forEach(b => { if (b.section === sec.id) b.section = ""; }); }, `Deleted section "${sec.name}"`);
}
async function removeBook(book) {
  if (!confirm(`Remove "${book.title}" from the library?`)) return;
  try { await sendCommand({ op: "remove", id: book.id }, `Remove ${book.title}`); log(`Removing "${book.title}"…`); say("Removing…"); watch(); }
  catch (e) { log(`Couldn't send that: ${e.message}`); }
}

// After sending something, check every few seconds until the inbox is empty and the build has finished.
function watch() {
  clearInterval(S.pollTimer); S.busyUntil = Date.now() + 6 * 60 * 1000;
  let quiet = 0;
  const tick = async () => {
    const pending = await refresh();
    const running = await buildRunning();
    if (pending === 0 && !running) {
      if (++quiet >= 2) { clearInterval(S.pollTimer); $("bar").hidden = true; say("All done. It shows up in the reader after the site finishes deploying (about a minute)."); }
    } else { quiet = 0; $("bar").hidden = false; say(running ? "Building on GitHub…" : `${pending} waiting to be converted…`); }
    if (Date.now() > S.busyUntil) { clearInterval(S.pollTimer); $("bar").hidden = true; say("Ready."); }
  };
  S.pollTimer = setInterval(tick, 6000); setTimeout(tick, 2500);
}
async function buildRunning() {
  try {
    const res = await gh("/actions/runs?per_page=3");
    if (!res.ok) return false;
    return (await res.json()).workflow_runs.some(r => r.status !== "completed");
  } catch (e) { return false; }
}

// ---------- wiring ----------
function start() {
  $("targetSel").onchange = () => { S.target = $("targetSel").value; };
  $("newSection").onclick = addSection;
  const drop = $("drop"), input = $("fileInput");
  drop.onclick = () => input.click();
  drop.onkeydown = e => { if (e.key === "Enter" || e.key === " ") input.click(); };
  input.onchange = () => { if (input.files.length) uploadFiles(input.files); input.value = ""; };
  for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); });
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); });
  drop.addEventListener("drop", e => uploadFiles(e.dataTransfer.files));
  window.addEventListener("dragover", e => e.preventDefault());
  window.addEventListener("drop", e => e.preventDefault());
  $("disconnect").onclick = () => { localStorage.removeItem(TOKEN_KEY); S.token = ""; S.connected = false; showScreen(); };
  $("tokenForm").onsubmit = async e => {
    e.preventDefault();
    const token = $("tokenInput").value.trim(); if (!token) return;
    $("connectMsg").textContent = "Checking…";
    try { await connect(token); S.connected = true; $("tokenInput").value = ""; $("connectMsg").textContent = ""; showScreen(); log("Connected."); await refresh(); renderTargets(); }
    catch (err) { S.token = ""; $("connectMsg").textContent = err.message; }
  };
  (async () => {
    if (S.token) { try { await connect(S.token); S.connected = true; } catch (e) { S.connected = false; $("connectMsg").textContent = e.message; } }
    showScreen();
    if (S.connected) { await refresh(); renderTargets(); }
    else if (!repoFull) $("connectMsg").textContent = "Open this page from your github.io address so it can tell which repo to use.";
  })();
}
start();
