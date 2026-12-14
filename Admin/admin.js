/*
  Bentley's Books - Admin (runs in your browser)
  Drop an EPUB -> it is saved into the repo's inbox/ folder through the GitHub API.
  A GitHub Action then converts it (the same Python converter as the desktop app), updates published/,
  and re-deploys the site. The reader on every device reads that same published/ folder.
*/
"use strict";
const $ = id => document.getElementById(id);
const TOKEN_KEY = "bentleysBooks.adminToken";
const doneLines = ["Sent. It will be on the shelf in a minute or two.", "Delivered. The library is getting a new book.", "Uploaded. Another one for the library."];

// Which repo is this? https://<owner>.github.io/<repo>/Admin/  ->  owner/repo   (or set it by hand below)
const REPO_OVERRIDE = "";                                  // e.g. "bentoniahacker/Bentleys-Books"
const repoFull = (() => {
  if (REPO_OVERRIDE) return REPO_OVERRIDE;
  const owner = location.hostname.split(".")[0], repo = location.pathname.split("/").filter(Boolean)[0];
  return owner && repo ? `${owner}/${repo}` : "";
})();
const apiBase = `https://api.github.com/repos/${repoFull}`;

const S = { token: localStorage.getItem(TOKEN_KEY) || "", branch: "main", year: new Date().getFullYear(), books: [], busyUntil: 0, pollTimer: null, seenStatus: 0 };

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
  const lib = await readPublishedJson("library.json");
  S.books = (lib && lib.books) || [];
  const pending = await countPending();
  renderShelf(pending);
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
function renderShelf(pending) {
  const shelf = $("shelf"); shelf.textContent = "";
  if (pending) { const p = document.createElement("div"); p.className = "pending"; p.textContent = `${pending} waiting to be converted…`; shelf.append(p); }
  if (!S.books.length) { const p = document.createElement("div"); p.className = "empty"; p.textContent = "Nothing on the shelf yet."; shelf.append(p); return; }
  const years = [...new Set(S.books.map(b => b.year || 0))].sort((a, b) => b - a);
  for (const year of years) {
    const h = document.createElement("div"); h.className = "yearHead"; h.textContent = year || "Undated";
    const rule = document.createElement("div"); rule.className = "rule"; shelf.append(h, rule);
    for (const b of S.books.filter(x => (x.year || 0) === year).sort((a, c) => (c.addedOn || 0) - (a.addedOn || 0))) {
      const row = document.createElement("div"); row.className = "row";
      const info = document.createElement("div"); info.className = "info";
      info.innerHTML = '<div class="t"></div><div class="m"></div>';
      info.firstChild.textContent = b.title;
      info.lastChild.textContent = `${b.author}  ·  ${b.chapterCount} chapters  ·  ${(b.wordCount || 0).toLocaleString()} words`;
      const yearBtn = document.createElement("button"); yearBtn.className = "textBtn"; yearBtn.textContent = "Change year"; yearBtn.onclick = () => changeYear(b);
      const rm = document.createElement("button"); rm.className = "textBtn"; rm.textContent = "Remove"; rm.onclick = () => removeBook(b);
      row.append(info, yearBtn, rm); shelf.append(row);
    }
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
    say(`Uploading ${file.name}…`); log(`Uploading ${file.name} under ${S.year}`);
    try {
      const path = `inbox/${S.year}/${Date.now()}-${safeName(file.name)}.epub`;
      await putFile(path, toBase64(await file.arrayBuffer()), `Add ${file.name}`);
      sent++; log(`Sent ${file.name}. Converting on GitHub…`);
    } catch (e) { log(`Couldn't upload ${file.name}: ${e.message}`); say(`Couldn't upload ${file.name}.`); }
  }
  $("bar").hidden = !sent;
  if (sent) { say(doneLines[Math.floor(Math.random() * doneLines.length)]); watch(); }
}
async function changeYear(book) {
  const answer = prompt(`File "${book.title}" under which year?`, book.year || S.year);
  const year = parseInt(answer, 10);
  if (!answer || !(year >= 1000 && year <= 2999)) return;
  try { await sendCommand({ op: "setYear", id: book.id, year }, `Move ${book.title} to ${year}`); log(`Moving "${book.title}" to ${year}…`); say(`Moving to ${year}…`); watch(); }
  catch (e) { log(`Couldn't send that: ${e.message}`); }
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
  $("yearLabel").textContent = S.year;
  $("yearDown").onclick = () => { S.year = Math.max(1900, S.year - 1); $("yearLabel").textContent = S.year; };
  $("yearUp").onclick = () => { S.year = Math.min(2100, S.year + 1); $("yearLabel").textContent = S.year; };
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
    try { await connect(token); S.connected = true; $("tokenInput").value = ""; $("connectMsg").textContent = ""; showScreen(); log("Connected."); await refresh(); }
    catch (err) { S.token = ""; $("connectMsg").textContent = err.message; }
  };
  (async () => {
    if (S.token) { try { await connect(S.token); S.connected = true; } catch (e) { S.connected = false; $("connectMsg").textContent = e.message; } }
    showScreen();
    if (S.connected) { await refresh(); S.seenStatus = S.seenStatus || 0; }
    else if (!repoFull) $("connectMsg").textContent = "Open this page from your github.io address so it can tell which repo to use.";
  })();
}
start();
