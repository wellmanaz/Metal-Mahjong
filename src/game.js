/* ---------- Game ---------- */
seedFromPrecomputed();
let TILE = 116, HALF = 58, DEPTH = 10, PAD = 20;
/* Phone detection: touch-first device with a small screen. */
const isPhone = () =>
  matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;
document.body.classList.toggle("phone", isPhone());
const wideMQ = matchMedia("(min-width: 900px)");
const isWide = () => !isPhone() && wideMQ.matches;
function applyWide() { document.body.classList.toggle("wide", isWide()); }
applyWide();
/* Size the board to the space it has: fill the whole centre on wide screens,
   fill the width elsewhere (the page scrolls vertically). */
function autoFit() {
  if (!tiles.length) return;
  if (isWide()) fitZoom(1.5); else fitWidth();
}
function applyBoardSize() {
  const pref = $("sizeSel").value;
  SMALL_BOARD = pref === "small" || (pref === "auto" && isPhone());
  TILE = SMALL_BOARD ? 64 : 116;
  HALF = TILE / 2;
  DEPTH = SMALL_BOARD ? 5 : 10;
  PAD = SMALL_BOARD ? 10 : 20;
  document.body.classList.toggle("small", SMALL_BOARD);
  document.body.style.setProperty("--tile", TILE + "px");
  document.body.style.setProperty("--tile-pad", SMALL_BOARD ? "3px" : "5px");
}
let covers = [], tiles = [], tray = [], history = [], layoutName = "", gameOver = false, lastFace = null;
let matchedLog = [], gameStartedAt = 0;     // faces in the order they were matched, for the end screen
let zoom = 1;
try { zoom = parseFloat(localStorage.getItem("metal-mahjong-zoom")) || 1; } catch (_) {}

const aliveSet = () => new Set(tiles.filter(t => t.alive).map(t => t.id));
const isFree = (t, alive = aliveSet()) => freeWith(t, alive);
const pOpen = () => parseFloat($("diffSel").value);

function newGame() {
  if (!covers.length) return;
  applyBoardSize();
  const choice = $("layoutSel").value;
  const names = Object.keys(LAYOUTS);
  // on a small board, "Any layout" only picks from the generators that scale down
  const pool = SMALL_BOARD ? ["Random stack"] : names;
  layoutName = choice === "*" ? pool[rnd(pool.length)] : choice;
  let geom;
  try { geom = buildGeom(finalizeLayout(LAYOUTS[layoutName](), true)); }
  catch (e) { status(`Layout "${layoutName}" failed to load: ${e.message}`); return; }
  const order = shuffleArr(covers.map((_, i) => i));
  const pairsPerAlbum = +$("copiesSel").value / 2;
  const facePairs = [];
  for (let i = 0; i < geom.length / 2; i++) facePairs.push(order[Math.floor(i / pairsPerAlbum) % order.length]);
  const asg = assignWithTray(geom, geom.map(g => g.id), facePairs, [], pOpen());
  if (!asg) { status(`Couldn't deal a winnable game on "${layoutName}". Pick another layout.`); return; }
  tiles = geom.map(g => ({ ...g, face: asg.get(g.id), alive: true }));
  tray = []; history = []; gameOver = false; lastFace = null;
  matchedLog = []; gameStartedAt = Date.now();
  $("lastCover").removeAttribute("src");
  $("lastBtn").disabled = true;
  showIntro();
  $("overlay").classList.remove("show");
  const albumsUsed = new Set(facePairs).size;
  const fl = filterLabel();
  $("layoutName").textContent = `${fl ? fl + " · " : ""}${layoutName}, ${Math.max(...geom.map(t => t.z)) + 1} levels, ${albumsUsed} albums`;
  status("Two matching covers in the tray clear. A fourth unmatched cover loses.");
  render();
  autoFit();
  $("boardWrap").scrollTo(0, 0);
  music.boardChanged();
  resetAuto();
}

function boardSize() {
  const maxZ = Math.max(0, ...tiles.map(t => t.z));
  const off = PAD + maxZ * DEPTH;
  return {
    off,
    w: off + (Math.max(...tiles.map(t => t.x)) + 2) * HALF + PAD,
    h: off + (Math.max(...tiles.map(t => t.y)) + 2) * HALF + PAD
  };
}

const coverTitle = c => `${c.artist} — ${c.title}${c.year ? " (" + c.year + ")" : ""}`;

/* Tile elements are created once per deal and kept across moves: a taken tile is hidden, not
   removed, so its cover is never requested again. (Rebuilding the board used to re-request every
   cover on every move, and each cover sits behind two uncacheable redirects, so on a cold cache
   or in Safari the whole board visibly blanked and reloaded.) */
let tileEls = [], tileElsFor = null;
function buildBoard() {
  const board = $("board");
  board.innerHTML = "";
  const { off, w, h } = boardSize();
  tileEls = tiles.map(t => {
    const el = document.createElement("div");
    el.className = "tile";
    el.style.left = (off + t.x * HALF - t.z * DEPTH) + "px";
    el.style.top = (off + t.y * HALF - t.z * DEPTH) + "px";
    el.style.zIndex = t.z * 10000 + t.y * 100 + t.x;
    el.tabIndex = 0;
    el.dataset.id = t.id;
    setFace(el, t);
    board.appendChild(el);
    return el;
  });
  tileElsFor = tiles;
  board.style.width = w + "px";
  board.style.height = h + "px";
  applyZoom();
}
function setFace(el, t) {               // only touches the DOM when the face changed (shuffle)
  if (el.dataset.face === String(t.face)) return;
  el.dataset.face = t.face;
  const c = covers[t.face];
  el.title = coverTitle(c);
  el.replaceChildren(coverImg(c));            // always try again on a new deal; failures were likely transient
}
/* archive.org's storage nodes return sporadic 500s under load (measured ~1 in 7 on a bad day,
   nearly all fine on a retry), so a cover gets three tries before the tile falls back to text.
   The query string only busts the browser's memory of the failed load; the archive ignores it. */
const COVER_RETRY_MS = [2500, 7000];
function coverImg(c) {
  const img = document.createElement("img");
  img.alt = coverTitle(c);
  let tries = 0;
  img.onload = () => coverLoaded(c.id);
  img.onerror = () => {
    if (tries < COVER_RETRY_MS.length) {
      const delay = COVER_RETRY_MS[tries++];
      setTimeout(() => { if (img.isConnected) img.src = coverUrl(c.id) + "?r=" + tries; }, delay);
      return;
    }
    coverFailed(c.id);
    img.replaceWith(fallbackFace(c));
  };
  img.src = coverUrl(c.id);
  return img;
}
function render() {
  if (tileElsFor !== tiles) buildBoard();
  const alive = aliveSet();
  for (const t of tiles) {
    const el = tileEls[t.id];
    setFace(el, t);
    el.hidden = !t.alive;
    if (!t.alive) continue;
    const covered = t.above.some(i => alive.has(i));
    el.className = "tile " + (covered ? "blocked covered" : freeWith(t, alive) ? "free" : "blocked sided");
  }
  renderTray();
  $("tilesLeft").textContent = `${alive.size} tiles`;
  $("btnUndo").disabled = !history.length;
  padSync();
}

/* When a cover image fails, the tile shows the artist and album as text so the
   game stays playable; if most covers fail, the Cover Art Archive is probably down. */
const coverHealth = { ok: new Set(), failed: new Set(), warned: false };
function fallbackFace(c) {
  const f = document.createElement("div");
  f.className = "fallback";
  const a = document.createElement("b"); a.textContent = c.artist;
  const t = document.createElement("span"); t.textContent = c.title;
  f.append(a, t);
  return f;
}
function coverLoaded(id) { coverHealth.ok.add(id); coverHealth.failed.delete(id); }
function coverFailed(id) {
  coverHealth.failed.add(id);
  const f = coverHealth.failed.size, o = coverHealth.ok.size;
  if (!coverHealth.warned && f >= 6 && f > o) {
    coverHealth.warned = true;
    status("The Cover Art Archive isn't responding, so tiles show album names instead. Try Reload covers later.");
  }
}

function renderTray() {
  const el = $("tray");
  el.innerHTML = "";
  for (let i = 0; i < TRAY_SIZE; i++) {
    const slot = document.createElement("div");
    slot.className = "slot";
    slot.setAttribute("role", "listitem");
    const id = tray[i];
    if (id !== undefined) {
      const c = covers[tiles[id].face];
      if (coverHealth.failed.has(c.id)) slot.appendChild(fallbackFace(c));
      else { const img = coverImg(c); img.title = img.alt; slot.appendChild(img); }
    }
    el.appendChild(slot);
  }
  el.classList.toggle("danger", tray.length >= TRAY_SIZE - 1);
}

function applyZoom() {
  const board = $("board");
  const w = parseFloat(board.style.width) || 0, h = parseFloat(board.style.height) || 0;
  board.style.transform = `scale(${zoom})`;
  $("sizer").style.width = w * zoom + "px";
  $("sizer").style.height = h * zoom + "px";
  try { localStorage.setItem("metal-mahjong-zoom", zoom); } catch (_) {}
}
function setZoom(z) { zoom = Math.max(.3, Math.min(2, Math.round(z * 100) / 100)); applyZoom(); }
function fitWidth() {
  const w = parseFloat($("board").style.width);
  zoom = Math.min(1.6, ($("boardWrap").clientWidth - 8) / w);
  applyZoom();
}
function fitZoom(max = 2) {
  const board = $("board"), wrap = $("boardWrap");
  const w = parseFloat(board.style.width), h = parseFloat(board.style.height);
  setZoom(Math.min(max, (wrap.clientWidth - 28) / w, (wrap.clientHeight - 28) / h));
}

function clickTile(id) {
  if (gameOver) return;
  const t = tiles[id];
  if (!t || !t.alive || !isFree(t)) return;
  history.push({ id, tray: tray.slice() });
  t.alive = false;
  const k = tray.findIndex(j => tiles[j].face === t.face);
  if (k >= 0) {
    tray.splice(k, 1);
    matchedLog.push(t.face);
    history[history.length - 1].matched = true;
    showMatch(t.face);
    music.onMatch(t.face);
    status("");
  } else {
    tray.push(id);
    status(tray.length === TRAY_SIZE - 1 ? "One slot left. Only a match is safe now." : "");
  }
  render();
  if (tray.length >= TRAY_SIZE) {
    gameOver = true;
    status("Tray full. Undo to back out, or start a new game.");
    showSummary(false);
  } else if (!tiles.some(t => t.alive) && !tray.length) {
    gameOver = true;
    showSummary(true);
  }
  resetAuto();
}

function showMatch(face) {
  const c = covers[face];
  lastFace = face;
  $("lastCover").src = coverUrl(c.id, 250);
  $("lastCover").alt = coverTitle(c);
  $("lastBtn").disabled = false;
  $("lastInfo").innerHTML = "";
  const a = document.createElement("div"); a.className = "artist"; a.textContent = c.artist;
  const b = document.createElement("div"); b.className = "album"; b.textContent = c.title + (c.year ? ` (${c.year})` : "");
  $("lastInfo").append(a, b);
}

function undo() {
  const last = history.pop();
  if (!last) return;
  tiles[last.id].alive = true;
  tray = last.tray;
  if (last.matched) matchedLog.pop();
  gameOver = false;
  $("overlay").classList.remove("show");
  status("");
  render();
  resetAuto();
}

function flash(ids) {
  ids.forEach((id, i) => {
    const el = document.querySelector(`.tile[data-id="${id}"]`);
    if (!el) return;
    el.classList.remove("hint"); void el.offsetWidth; el.classList.add("hint");
    if (i === 0) el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  });
}

function hint() {                       // returns the ids it flashed (the controller moves its highlight there)
  if (gameOver) return [];
  const alive = aliveSet();
  const free = tiles.filter(t => t.alive && freeWith(t, alive));
  const trayMatch = free.find(t => tray.some(j => tiles[j].face === t.face));
  if (trayMatch) { flash([trayMatch.id]); status("That one completes a cover in the tray."); return [trayMatch.id]; }
  const byFace = {};
  free.forEach(t => (byFace[t.face] ||= []).push(t));
  const pair = Object.values(byFace).find(g => g.length >= 2);
  if (pair && tray.length <= TRAY_SIZE - 2) { flash([pair[0].id, pair[1].id]); status("Those two match each other."); return [pair[0].id, pair[1].id]; }
  status(tray.length >= TRAY_SIZE - 1
    ? "No safe move. Undo or shuffle."
    : "No match is reachable. Take a tile you think uncovers something useful.");
  return [];
}

function reshuffle() {
  if (gameOver) return;
  const alive = tiles.filter(t => t.alive);
  if (!alive.length) return;
  const counts = {};
  alive.forEach(t => counts[t.face] = (counts[t.face] || 0) + 1);
  const trayFaces = tray.map(j => tiles[j].face);
  trayFaces.forEach(f => counts[f]--);          // each tray tile's partner stays on the board
  const pairFaces = [];
  for (const [f, n] of Object.entries(counts)) for (let i = 0; i < n / 2; i++) pairFaces.push(+f);
  const asg = assignWithTray(tiles, alive.map(t => t.id), shuffleArr(pairFaces), trayFaces, pOpen());
  if (!asg) { status("Couldn't find a winnable shuffle from here. Try undo."); return; }
  alive.forEach(t => t.face = asg.get(t.id));
  history = [];
  status("Shuffled into a winnable arrangement. Undo history cleared.");
  render();
  resetAuto();
}

/* ---------- End screen ----------
   Every album matched this game, with the songs that played for it and plain
   search links to Spotify and Apple Music (no affiliate or tracking parameters). */
const spotifyLink = q => `https://open.spotify.com/search/${encodeURIComponent(q)}`;
const appleLink = q => `https://music.apple.com/us/search?term=${encodeURIComponent(q)}`;
function hx(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else e.setAttribute(k, v);
  }
  kids.flat().forEach(k => k != null && e.append(k));
  return e;
}
function linkPair(q, appleUrl) {
  return hx("span", { class: "links" },
    hx("a", { class: "sp", href: spotifyLink(q), target: "_blank", rel: "noopener noreferrer", text: "Spotify" }),
    hx("a", { class: "am", href: appleUrl || appleLink(q), target: "_blank", rel: "noopener noreferrer", text: "Apple Music" }));
}
function formatDuration(ms) {
  const s = Math.round(ms / 1000), m = Math.floor(s / 60);
  return m ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}
function showSummary(won) {
  const title = $("overlayText");
  title.textContent = won ? "Cleared!" : "Tray full";
  title.classList.toggle("lost", !won);
  const totalPairs = tiles.length / 2;
  const left = tiles.filter(t => t.alive).length;
  $("sumStats").textContent = [
    `${matchedLog.length} of ${totalPairs} pairs matched`,
    won ? null : `${left} tiles left on the board`,
    `${formatDuration(Date.now() - gameStartedAt)}`,
    filterLabel() || null,
  ].filter(Boolean).join(" · ");

  const list = $("sumList");
  list.replaceChildren();
  const order = [], counts = new Map();
  for (const f of matchedLog) {
    if (!counts.has(f)) order.push(f);
    counts.set(f, (counts.get(f) || 0) + 1);
  }
  if (!order.length) list.append(hx("li", { class: "sumEmpty", text: "No pairs matched this time." }));
  for (const f of order) {
    const c = covers[f];
    const songs = music.played.filter(p => p.face === f);
    const songList = hx("ul", { class: "sumSongs" },
      songs.length
        ? songs.map(s => hx("li", {},
            hx("span", {}, hx("span", { class: "note", text: "♪ " }), s.title,
              s.artist && norm(s.artist) !== norm(c.artist) ? ` (${s.artist})` : ""),
            linkPair(`${s.artist || c.artist} ${s.title}`, s.appleUrl)))
        : hx("li", { class: "none", text: "No song played for this album" }));
    list.append(hx("li", { class: "sumItem" },
      hx("img", { src: coverUrl(c.id), alt: "", loading: "lazy" }),
      hx("div", { class: "sumText" },
        hx("div", { class: "sumAlbum" },
          hx("b", { text: c.artist }), ` — ${c.title} `,
          c.year ? hx("span", { class: "yr", text: `(${c.year})` }) : null,
          counts.get(f) > 1 ? hx("span", { class: "sumCount", text: ` ×${counts.get(f)}` }) : null),
        linkPair(`${c.artist} ${c.title}`),
        songList)));
  }
  list.scrollTop = 0;
  $("btnOverlayUndo").hidden = won;
  $("overlay").classList.add("show");
  $("btnOverlayNew").focus();
}

/* ---------- Auto-pick (optional) ----------
   If enabled and no tile is picked within the chosen delay, the best move is made:
   1) a free tile that completes a cover in the tray,
   2) one of a matching pair that are both free,
   3) the free tile whose removal uncovers a match (its own partner, a tray
      partner, or a partner of another free tile), then whichever uncovers most.
   With one tray slot left and no completing tile, it does nothing. */
let autoTimer = null;

function resetAuto() {
  clearTimeout(autoTimer);
  autoTimer = null;
  const secs = +$("autoPick").value;
  const bar = $("autoBar");
  $("autoTrack").hidden = !secs;
  bar.classList.remove("run");
  if (!secs || gameOver || !tiles.some(t => t.alive) || document.hidden || !$("padMenu").hidden) return;
  bar.style.setProperty("--auto-dur", secs + "s");
  void bar.offsetWidth;                 // restart the CSS animation
  bar.classList.add("run");
  autoTimer = setTimeout(autoPick, secs * 1000);
}

function bestMove() {
  const alive = aliveSet();
  const free = tiles.filter(t => t.alive && freeWith(t, alive));
  if (!free.length) return null;
  const trayFaces = new Set(tray.map(j => tiles[j].face));
  const completes = free.find(t => trayFaces.has(t.face));
  if (completes) return completes.id;
  if (tray.length >= TRAY_SIZE - 1) return null;
  const byFace = {};
  free.forEach(t => (byFace[t.face] ||= []).push(t));
  const pair = Object.values(byFace).find(g => g.length >= 2);
  if (pair) return pair[0].id;
  let best = null, bestScore = -1;
  for (const t of free) {
    const without = new Set(alive);
    without.delete(t.id);
    const exposed = tiles.filter(u => u.alive && u.id !== t.id && !freeWith(u, alive) && freeWith(u, without));
    let score = exposed.length;
    if (exposed.some(u => u.face === t.face)) score += 1000;
    if (exposed.some(u => trayFaces.has(u.face))) score += 500;
    if (exposed.some(u => free.some(f => f.id !== t.id && f.face === u.face))) score += 300;
    if (score > bestScore) { bestScore = score; best = t; }
  }
  return best ? best.id : null;
}

function autoPick() {
  autoTimer = null;
  $("autoBar").classList.remove("run");
  if (gameOver) return;
  if (drag) { autoTimer = setTimeout(autoPick, 1000); return; }   // wait until the peek ends
  const id = bestMove();
  if (id === null) { status("Time's up, but there's no safe move to make for you."); return; }
  flash([id]);
  status("Time's up. Auto-picked the best move.");
  setTimeout(() => { if (!gameOver && tiles[id].alive && !drag) clickTile(id); else resetAuto(); }, 500);
}
document.addEventListener("visibilitychange", resetAuto);

/* ---------- Music ----------
   The song only changes when you make a match. The matched album's tracks are
   ranked by Deezer popularity and played in that order (30-second previews),
   looping until the next match. iTunes is the fallback. */
function jsonp(url, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const cb = "cb_" + Date.now() + "_" + rnd(1e6);
    const s = document.createElement("script");
    const done = () => { clearTimeout(timer); delete window[cb]; s.remove(); };
    const timer = setTimeout(() => { done(); reject(new Error("timeout")); }, timeout);
    window[cb] = data => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error("script failed")); };
    s.src = url + "&callback=" + cb;
    document.head.appendChild(s);
  });
}

/* Album hits, most popular first. Lookup order:
   1) Deezer search for "artist title", filtered to that album
   2) iTunes search for the album
   3) Deezer top tracks for the artist (so a match always changes the song
      when the band is on Deezer at all). */
const hitsCache = {};
const deezerTrack = x => ({ title: x.title_short || x.title, artist: x.artist.name, album: x.album?.title || "", preview: x.preview, rank: x.rank || 0 });
function rankedUnique(list) {
  const seen = new Set();
  return list.sort((a, b) => b.rank - a.rank).filter(x => {
    const k = norm(x.title);
    if (!x.preview || seen.has(k)) return false;
    seen.add(k); return true;
  });
}
async function albumHits(c, fresh = false) {
  const cached = hitsCache[c.id];
  if (!fresh && cached && Date.now() - cached.at < 20 * 60 * 1000) return cached.list;   // Deezer preview links expire
  const na = norm(c.artist).slice(0, 8), nt = norm(c.title);
  const artistOk = name => norm(name || "").includes(na);
  // whole title must match (a "(Remastered)"-style suffix is fine); "Part I" must not pick up "Part II"
  const albumOk = t => {
    const n = norm(t || "");
    if (!n.startsWith(nt) || /\blive\b/i.test(t || "")) return false;
    return !(/(^|[^a-z])i$/i.test(c.title.trim()) && /^i/.test(n.slice(nt.length)));
  };
  let list = [], source = "album";
  const deezerAlbum = async q => {
    const data = await jsonp(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=50&output=jsonp`);
    return rankedUnique((data.data || []).filter(x => artistOk(x.artist?.name) && albumOk(x.album?.title)).map(deezerTrack));
  };
  // Deezer's advanced artist:"" album:"" syntax returns nothing via JSONP (tested Sept 2026),
  // so use a plain search and filter the results ourselves.
  try { list = await deezerAlbum(`${c.artist} ${c.title}`); } catch (e) { console.warn("Deezer lookup failed", e); }
  if (!list.length) {
    try {
      const url = `https://itunes.apple.com/search?media=music&entity=song&limit=50&term=${encodeURIComponent(c.artist + " " + c.title)}`;
      let data;
      try { data = await (await fetch(url)).json(); } catch (_) { data = await jsonp(url); }
      list = (data.results || [])
        .filter(x => x.previewUrl && artistOk(x.artistName) && albumOk(x.collectionName))
        .map(x => ({ title: x.trackName, artist: x.artistName, album: x.collectionName, preview: x.previewUrl,
                     appleUrl: (x.trackViewUrl || "").split("?")[0] || null }));
    } catch (e) { console.warn("iTunes lookup failed", e); }
  }
  if (!list.length) {
    try {
      const ar = await jsonp(`https://api.deezer.com/search/artist?q=${encodeURIComponent(c.artist)}&limit=10&output=jsonp`);
      const artist = (ar.data || []).find(x => norm(x.name) === norm(c.artist)) || (ar.data || []).find(x => artistOk(x.name));
      if (artist) {
        const top = await jsonp(`https://api.deezer.com/artist/${artist.id}/top?limit=15&output=jsonp`);
        list = rankedUnique((top.data || []).map(deezerTrack));
        source = "artist";
      }
    } catch (e) { console.warn("Deezer artist lookup failed", e); }
  }
  list.source = source;
  hitsCache[c.id] = { at: Date.now(), list };
  return list;
}

const music = {
  audio: new Audio(),
  on: true,
  playing: false,
  hits: [], idx: 0, face: null, token: 0,
  played: [],       // songs heard this game, for the end screen
  mode() { return $("musSource").value; },

  now(text, track) {
    const el = $("musNow");
    if (!track) { el.textContent = text; return; }
    el.innerHTML = "";
    const b = document.createElement("b"); b.textContent = track.title;
    el.append(b, document.createTextNode(` by ${track.artist}, from ${track.album}${text ? " " + text : ""}`));
  },
  setPlaying(p) { this.playing = p; $("musPlay").textContent = p ? "Pause" : "Play"; },

  async onMatch(face) {
    const mode = this.mode();
    if (mode === "embed") return;              // the embedded Spotify player can't be controlled from here
    this.on = true;                            // a match always starts music, even if it was paused
    const my = ++this.token;
    const c = covers[face];
    this.now(`Finding the biggest songs on ${c.title}…`);
    let hits = [];
    try { hits = await albumHits(c); } catch (e) { console.warn(e); }
    if (my !== this.token) return;
    if (!hits.length) {
      console.warn("No preview found for", c.artist, "—", c.title);
      this.now(`Couldn't find ${c.artist} on Deezer or iTunes. Keeping the current song.`);
      return;
    }
    this.face = face; this.hits = hits; this.idx = 0;
    this.playPreview(0, my);
  },

  async playPreview(i, my = this.token, retried = false) {
    for (let n = 0; n < this.hits.length; n++) {
      const idx = (i + n) % this.hits.length;
      const h = this.hits[idx];
      if (!h.preview) continue;
      this.audio.src = h.preview;
      try { await this.audio.play(); }
      catch (e) {
        if (e.name === "NotAllowedError") {       // browser autoplay block: leave it queued for the Play button
          this.idx = idx; this.setPlaying(false);
          this.now("(press Play: the browser blocked autoplay)", h);
          return;
        }
        console.warn(e); continue;
      }
      if (my !== this.token) return;
      this.idx = idx;
      this.setPlaying(true);
      if (!this.played.some(p => p.face === this.face && p.title === h.title))
        this.played.push({ face: this.face, title: h.title, artist: h.artist, appleUrl: h.appleUrl });
      this.now(this.hits.source === "artist"
        ? `(album not on Deezer, playing the band's top songs: ${idx + 1} of ${this.hits.length})`
        : `(hit ${idx + 1} of ${this.hits.length}, preview)`, h);
      return;
    }
    if (!retried && this.face !== null) {               // links probably expired: fetch fresh ones once
      const fresh = await albumHits(covers[this.face], true).catch(() => []);
      if (my !== this.token) return;
      if (fresh.length) { this.hits = fresh; return this.playPreview(0, my, true); }
    }
    this.setPlaying(false);
    this.now("Previews for this album wouldn't play.");
  },

  next() {
    if (!this.hits.length) return;
    this.on = true;
    this.playPreview(this.idx + 1);
  },

  toggle() {
    if (this.playing) { this.audio.pause(); this.on = false; this.setPlaying(false); }
    else if (this.hits.length && this.audio.currentTime === 0) { this.on = true; this.playPreview(this.idx); }
    else if (this.audio.src && !this.audio.ended) { this.on = true; this.audio.play(); this.setPlaying(true); }
    else if (this.hits.length) { this.on = true; this.playPreview(this.idx); }
  },

  stopAll() {
    this.token++;
    this.audio.pause();
    this.setPlaying(false);
  },

  boardChanged() { this.played = []; this.hits = []; this.face = null; this.token++; },   // drop lookups from the last game
};
music.audio.volume = 0.5;
/* Unlock audio on the first tap so songs can start later, after the network lookup
   finishes (Safari otherwise refuses play() outside the original gesture). */
function silentWavUrl() {
  const b = new ArrayBuffer(46), v = new DataView(b);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 38, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  w(36, "data"); v.setUint32(40, 2, true); v.setUint8(44, 128); v.setUint8(45, 128);
  return URL.createObjectURL(new Blob([b], { type: "audio/wav" }));
}
document.addEventListener("pointerdown", () => {
  if (music.audio.src) return;
  music.audio.src = silentWavUrl();
  music.audio.play().then(() => music.audio.pause()).catch(() => {});
}, { once: true, capture: true });
music.audio.addEventListener("ended", () => { if (music.on && music.mode() === "board") music.playPreview(music.idx + 1); });

$("musPlay").onclick = () => music.toggle();
$("musNext").onclick = () => music.next();
$("musVol").oninput = e => { music.audio.volume = +e.target.value; };
$("lastBtn").onclick = () => { if (lastFace !== null) { music.on = true; music.onMatch(lastFace); } };

function spotifyEmbed(link) {
  const m = /open\.spotify\.com\/(?:intl-[a-z]+\/)?(playlist|album)\/([A-Za-z0-9]+)/.exec(link || "");
  if (!m) return false;
  const f = document.createElement("iframe");
  f.src = `https://open.spotify.com/embed/${m[1]}/${m[2]}?theme=0`;
  f.allow = "autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture";
  f.loading = "lazy";
  f.title = "Spotify player";
  $("spotifyFrame").replaceChildren(f);
  return true;
}
function showMusicSource() {
  const mode = $("musSource").value;
  $("musPlayer").hidden = mode === "embed";
  $("musEmbed").hidden = mode !== "embed";
}
$("musSource").onchange = () => { music.stopAll(); music.hits = []; music.now("Make a match to hear that album's biggest songs."); showMusicSource(); saveSettings(); };
$("spotifyLoad").onclick = () => {
  if (spotifyEmbed($("spotifyUrl").value.trim())) saveSettings();
  else status("That isn't a Spotify playlist or album link.");
};

/* ---------- Wiring ---------- */
/* Press to take a tile; press and drag to lift it and preview what it uncovers.
   Releasing after a drag snaps the tile back without taking it. */
const DRAG_THRESHOLD = 8;
let drag = null;
let padATime = 0, pointerTapTime = 0;   // a pad A and a pointer tap within 300 ms are one press (Edge on Xbox can send both)
/* Tiles that would become free if this one were gone. */
function uncoveredBy(id, alive = aliveSet()) {
  const without = new Set(alive); without.delete(id);
  return tiles.filter(t => t.alive && t.id !== id && !freeWith(t, alive) && freeWith(t, without)).map(t => t.id);
}
$("board").addEventListener("pointerdown", e => {
  const el = e.target.closest(".tile");
  if (!el || e.button > 0 || gameOver) return;
  e.preventDefault();
  el.setPointerCapture(e.pointerId);
  drag = { el, id: +el.dataset.id, x: e.clientX, y: e.clientY, pid: e.pointerId, moved: false, z: el.style.zIndex, peeked: [] };
});
$("board").addEventListener("pointermove", e => {
  if (!drag || e.pointerId !== drag.pid) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    drag.el.classList.remove("snap");
    drag.el.classList.add("dragging");
    drag.el.style.zIndex = 999999;
    for (const id of uncoveredBy(drag.id)) {
      const el = tileEls[id];
      if (el) { el.classList.add("peek"); drag.peeked.push(el); }
    }
  }
  drag.el.style.transform = `translate(${dx / zoom}px, ${dy / zoom}px)`;
});
function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.pid) return;
  const d = drag;
  drag = null;
  if (!d.moved) {
    if (!cancelled && Date.now() - padATime > 300) { pointerTapTime = Date.now(); clickTile(d.id); }
    return;
  }
  d.el.classList.remove("dragging");
  d.el.classList.add("snap");
  d.el.style.transform = "";
  d.peeked.forEach(el => el.classList.remove("peek"));
  setTimeout(() => { d.el.classList.remove("snap"); d.el.style.zIndex = d.z; }, 220);
}
$("board").addEventListener("pointerup", e => endDrag(e, false));
$("board").addEventListener("pointercancel", e => endDrag(e, true));
$("board").addEventListener("dragstart", e => e.preventDefault());
$("board").addEventListener("keydown", e => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const el = e.target.closest(".tile"); if (el) { e.preventDefault(); clickTile(+el.dataset.id); }
});

/* Layout menu + imported layouts */
const CUSTOM_KEY = "metal-mahjong-custom-layouts";
function addLayoutOption(name) {
  const o = document.createElement("option");
  o.value = o.textContent = name;
  $("layoutSel").appendChild(o);
}
Object.keys(LAYOUTS).forEach(addLayoutOption);
let customLayouts = [];
try { customLayouts = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "[]"); } catch (_) {}
for (const c of customLayouts) {
  try { parseKmahjongg(c.text); LAYOUTS[c.name] = () => parseKmahjongg(c.text); addLayoutOption(c.name); } catch (_) {}
}
{ const any = document.createElement("option"); any.value = "*"; any.textContent = "Any layout"; $("layoutSel").appendChild(any); }
$("btnImport").onclick = () => { $("importErr").textContent = ""; $("importDlg").showModal(); };
$("importAdd").onclick = e => {
  const name = $("importName").value.trim(), text = $("importText").value;
  if (!name || !text.trim()) return;
  e.preventDefault();
  try {
    const t = parseKmahjongg(text);
    for (const p of t) for (const q of t)
      if (p !== q && p.z === q.z && overlap(p, q)) throw new Error("Two tiles overlap on the same level");
    if (t.length < 4) throw new Error("A layout needs at least 4 tiles");
    const isNew = !LAYOUTS[name];
    LAYOUTS[name] = () => parseKmahjongg(text);
    if (isNew) addLayoutOption(name);
    customLayouts = customLayouts.filter(c => c.name !== name).concat({ name, text });
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(customLayouts)); } catch (_) {}
    $("importDlg").close();
    $("layoutSel").value = name;
    saveSettings();
    newGame();
  } catch (err) { $("importErr").textContent = err.message; }
};

/* Category + decade menus */
const MIN_ALBUMS = 6;
for (const [k, v] of Object.entries(GENRES)) $("genreSel").add(new Option(v.label, k));
function updateDecadeOptions() {
  const genre = $("genreSel").value;
  $("decadeSel").replaceChildren();
  for (const k of DECADE_ORDER) {
    const v = DECADES[k];
    const n = k === "all" ? 1 : catalogFor(genre, k).length;
    const o = new Option(n ? v.label : `${v.label} (none)`, k);
    o.disabled = !n;
    $("decadeSel").add(o);
  }
}
const filterLabel = () => {
  const g = $("genreSel").value, dd = $("decadeSel").value;
  if (g === "all" && dd === "all") return "";
  return [g === "all" ? "" : GENRES[g].label, dd === "all" ? "" : DECADES[dd].label].filter(Boolean).join(", ");
};

/* Settings (remembered between sessions) */
const SETTINGS_KEY = "metal-mahjong-settings";
function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      genre: $("genreSel").value, decade: $("decadeSel").value, size: $("sizeSel").value, copies: $("copiesSel").value, side: $("sideBlock").checked, autoDelay: $("autoPick").value, layout: $("layoutSel").value,
      diff: $("diffSel").value, music: $("musSource").value, spotify: $("spotifyUrl").value.trim()
    }));
  } catch (_) {}
}
try {
  const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
  if (s.copies) $("copiesSel").value = s.copies;
  if (s.size) $("sizeSel").value = s.size;
  if (s.genre && GENRES[s.genre]) $("genreSel").value = s.genre;
  updateDecadeOptions();
  if (s.decade && DECADES[s.decade] && catalogFor($("genreSel").value, s.decade).length) $("decadeSel").value = s.decade;
  if (s.diff) $("diffSel").value = s.diff;
  if (typeof s.side === "boolean") $("sideBlock").checked = s.side;
  if (s.autoDelay && [...$("autoPick").options].some(o => o.value === s.autoDelay)) $("autoPick").value = s.autoDelay;
  if (s.layout && [...$("layoutSel").options].some(o => o.value === s.layout)) $("layoutSel").value = s.layout;
  if (s.spotify) { $("spotifyUrl").value = s.spotify; spotifyEmbed(s.spotify); }
  if (s.music && [...$("musSource").options].some(o => o.value === s.music)) $("musSource").value = s.music;
} catch (_) {}
if (!$("decadeSel").options.length) updateDecadeOptions();
SIDE_BLOCKING = $("sideBlock").checked;
showMusicSource();

/* Game settings are staged: changing one doesn't deal a new board until Start is pressed. */
let pendingStart = false;
function markPending() {
  pendingStart = true;
  saveSettings();
  $("btnStart").classList.add("pending");
  $("btnStart").textContent = "▶ Start with these settings";
  status("Settings changed. Press Start to deal a new board.");
}
function startGame() {
  pendingStart = false;
  $("btnStart").classList.remove("pending");
  $("btnStart").textContent = "▶ Start game";
  SIDE_BLOCKING = $("sideBlock").checked;        // rule changes only take effect on a new deal
  boot();                                        // reloads the album pool if category/decade/size changed (cached otherwise)
}
$("btnStart").onclick = startGame;
$("layoutSel").onchange = markPending;
$("sizeSel").onchange = markPending;
$("genreSel").onchange = () => {
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}").decade; } catch (_) {}
  updateDecadeOptions();                           // falls back to "All decades" if the old decade has nothing
  if (prev && prev !== "all" && catalogFor($("genreSel").value, prev).length) $("decadeSel").value = prev;
  markPending();
};
$("decadeSel").onchange = markPending;
/* Phone: every option lives in a menu under the ☰ button, so the tray and board get the screen. */
function setMenuOpen(open) {
  $("menuPanel").classList.toggle("open", open);
  $("menuBtn").setAttribute("aria-expanded", open);
  $("menuBtn").textContent = open ? "✕" : "☰";
}
$("menuBtn").onclick = () => setMenuOpen(!$("menuPanel").classList.contains("open"));
if (isPhone()) {
  $("menuPanel").appendChild(document.querySelector(".music"));
  $("settingsBox").appendChild($("btnReload"));
  // close when you touch the board, anywhere outside the menu, or after an action button
  document.addEventListener("pointerdown", e => {
    if (!e.target.closest("#menuPanel, #menuBtn")) setMenuOpen(false);
  }, { capture: true });
  ["btnNew", "btnHint", "btnShuffle", "btnUndo", "btnStart"].forEach(id => $(id).addEventListener("click", () => setMenuOpen(false)));
}
let resizeTimer = null;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { applyWide(); autoFit(); }, 120);
});
$("copiesSel").onchange = markPending;
$("diffSel").onchange = markPending;
$("sideBlock").onchange = markPending;
$("autoPick").onchange = () => { saveSettings(); resetAuto(); };
$("btnNew").onclick = () => (pendingStart ? startGame() : newGame());
$("btnOverlayNew").onclick = () => (pendingStart ? startGame() : newGame());
$("btnOverlayUndo").onclick = undo;
$("btnHint").onclick = hint;
$("btnShuffle").onclick = reshuffle;
$("btnUndo").onclick = undo;
$("btnReload").onclick = () => { coverHealth.ok.clear(); coverHealth.failed.clear(); coverHealth.warned = false; boot(true); };
$("zoomIn").onclick = () => setZoom(zoom + .1);
$("zoomOut").onclick = () => setZoom(zoom - .1);
$("zoomFit").onclick = () => autoFit();

/* ---------- Controller (Gamepad API) ----------
   Xbox and other "standard" gamepads. The D-pad or left stick moves a highlight between the
   tiles you can take; A takes the highlighted tile, B undoes (the tile goes back and stays
   highlighted), X hints (the highlight jumps to the hinted tile), Y shuffles, LB/RB step to
   the previous/next free tile in reading order, and holding LT or RT lifts the highlighted
   tile to show what it would uncover. Menu (≡) opens a settings panel built from the
   normal controls, so staged settings and Start behave exactly as with the mouse.
   Edge on Xbox:
   - Holding Menu opens Edge's own menu (browsing vs game controls), so settings open when
     Menu is released after a short press. Clicking the right stick also opens them, in
     case Edge keeps Menu to itself.
   - View is left alone: Edge on Xbox drops page focus when it is pressed.
   - Edge may also deliver the pad as Gamepad* key events; a press that arrives both ways
     within PAD_DEDUPE ms counts once.
   Pointer and touch keep working: a pointer press or a real mouse move hides the highlight
   until the pad is used again. */
const PAD_BUTTONS = { 0: "a", 1: "b", 2: "x", 3: "y", 4: "lb", 5: "rb", 6: "lt", 7: "rt", 9: "menu", 11: "rs", 12: "up", 13: "down", 14: "left", 15: "right" };
const PAD_KEYS = {
  GamepadA: "a", GamepadB: "b", GamepadX: "x", GamepadY: "y",
  GamepadLeftShoulder: "lb", GamepadRightShoulder: "rb", GamepadLeftTrigger: "lt", GamepadRightTrigger: "rt",
  GamepadMenu: "menu", GamepadRightThumbstick: "rs",
  GamepadDPadUp: "up", GamepadDPadDown: "down", GamepadDPadLeft: "left", GamepadDPadRight: "right",
  GamepadLeftThumbstickUp: "up", GamepadLeftThumbstickDown: "down", GamepadLeftThumbstickLeft: "left", GamepadLeftThumbstickRight: "right",
};
const ARROW_KEYS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
const PAD_REPEAT = new Set(["up", "down", "left", "right", "lb", "rb"]);
const PAD_STICK = 0.55, PAD_FIRST_REPEAT = 300, PAD_NEXT_REPEAT = 130, PAD_DEDUPE = 250, MENU_TAP_MS = 600;

/* The line under the last cover, before the first move, says how to take a tile here: with a
   controller on an Xbox or once a pad is used, by tapping on a touch screen, by clicking otherwise. */
const ON_XBOX = /xbox/i.test(navigator.userAgent || "");
function introText() {
  if (ON_XBOX || padOn) return "D-pad or stick picks a free tile, A moves it into the tray.";
  return matchMedia("(pointer: coarse)").matches ? "Tap free tiles to move them into the tray." : "Click free tiles to move them into the tray.";
}
function showIntro() { $("lastInfo").innerHTML = `<div class="album" data-intro>${introText()}</div>`; }
function refreshIntro() { if ($("lastInfo").querySelector("[data-intro]")) showIntro(); }

let padOn = false, padIntroShown = false, padCursor = null, padFor = null, padPointerDist = 0, pointerMovedAt = 0;
const padPeekHolds = new Set();         // "lt"/"rt" currently held
const padHeld = new Map();              // pad index -> Map(action -> { since, last, stale })
const padLastPress = {};                // action -> { src, at }, to merge pad + key copies of one press
const keyDownAt = {};                   // key -> time, for Menu taps and trigger holds sent as keys

/* Board geometry in half-tile units: a tile's visual centre (upper levels sit up and left). */
const tileCentre = t => ({ x: t.x + 1 - t.z * DEPTH / HALF, y: t.y + 1 - t.z * DEPTH / HALF });
const freeTiles = (alive = aliveSet()) => tiles.filter(t => t.alive && freeWith(t, alive));
function readingOrder(list) {
  return list.map(t => ({ t, c: tileCentre(t) }))
    .sort((a, b) => Math.round(a.c.y / 2) - Math.round(b.c.y / 2) || a.c.x - b.c.x || b.t.z - a.t.z)
    .map(o => o.t);
}
function nearestTile(list, from) {
  const f = tileCentre(from);
  let best = null, bestD = Infinity;
  for (const t of list) {
    const c = tileCentre(t), d = (c.x - f.x) ** 2 + (c.y - f.y) ** 2 - t.z * 1e-3;   // ties: the higher tile
    if (d < bestD) { bestD = d; best = t; }
  }
  return best;
}
/* Next free tile in a direction: closest along the press, with sideways distance counting
   double; tiles within a 50° cone win over ones further off to the side. */
function tileInDirection(from, dx, dy) {
  const f = tileCentre(from);
  let best = null, bestScore = Infinity, bestInCone = false;
  for (const t of freeTiles()) {
    if (t.id === from.id) continue;
    const c = tileCentre(t), ox = c.x - f.x, oy = c.y - f.y;
    const along = ox * dx + oy * dy, across = Math.abs(ox * dy) + Math.abs(oy * dx);
    if (along < 0.5) continue;
    const inCone = across <= along * 1.2 + 0.6, score = along + across * 2;
    if ((inCone && !bestInCone) || (inCone === bestInCone && score < bestScore)) { best = t; bestScore = score; bestInCone = inCone; }
  }
  return best;
}

/* Puts the highlight (and the peek, while a trigger is held) on the board. Called after every
   render(); if the highlighted tile was taken or got covered, the highlight moves to the nearest
   free tile, which is usually the one that was underneath. */
function padSync(scroll = false) {
  if (tileElsFor !== tiles) return;
  document.querySelectorAll(".tile.padCursor, .tile.lifted, .tile.padPeek").forEach(el => el.classList.remove("padCursor", "lifted", "padPeek"));
  if (padFor !== tiles) { padFor = tiles; padCursor = null; }
  const alive = aliveSet();
  let t = padCursor === null ? null : tiles[padCursor];
  if (!t || !t.alive || !freeWith(t, alive)) {
    const free = freeTiles(alive);
    t = t ? nearestTile(free, t) : readingOrder(free)[0];
    padCursor = t ? t.id : null;
  }
  if (!t) return;
  const el = tileEls[t.id];
  el.classList.add("padCursor");
  if (padPeekHolds.size && padOn) {
    el.classList.add("lifted");
    uncoveredBy(t.id, alive).forEach(id => tileEls[id].classList.add("padPeek"));
  }
  if (scroll && padOn) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  // keep keyboard focus on the highlight so Enter on a focused tile takes the same tile
  if (document.activeElement?.classList?.contains("tile") && document.activeElement !== el) el.focus({ preventScroll: true });
}
function setCursor(id) { padCursor = id; padSync(true); }

function padEnter() {
  padPointerDist = 0;
  if (padOn) return;
  padOn = true;
  document.body.classList.add("padMode");
  refreshIntro();
  if (!padIntroShown) {
    padIntroShown = true;
    status("Controller: D-pad moves, A takes the tile, B undoes, X hints, Y shuffles, ≡ opens settings.");
  }
  padSync(true);
}
function padExit() {
  if (!padOn) return;
  padOn = false;
  padPeekHolds.clear();
  document.body.classList.remove("padMode");
  refreshIntro();
  padSync();
}
document.addEventListener("pointerdown", padExit, { capture: true });
document.addEventListener("pointermove", e => {       // a real mouse moving hands control back to the pointer
  const moved = Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
  if (!moved) return;
  pointerMovedAt = Date.now();
  padPointerDist += moved;
  if (padOn && padPointerDist > 40) padExit();
});

/* One press from either source. Menu acts on release (a hold belongs to Edge); triggers act while held. */
function padPress(a, src) {
  const now = Date.now(), last = padLastPress[a];
  if (last && last.src !== src && now - last.at < PAD_DEDUPE) return;
  padLastPress[a] = { src, at: now };
  if (a === "menu") { padEnter(); return; }
  if (a === "lt" || a === "rt") {
    padEnter();
    if ($("padMenu").hidden && !$("overlay").classList.contains("show")) { padPeekHolds.add(a); padSync(); }
    return;
  }
  padAction(a);
}
function padRelease(a, heldMs, src) {
  if (a === "menu") {
    const last = padLastPress.menuUp;
    if (last && last.src !== src && Date.now() - last.at < PAD_DEDUPE) return;
    padLastPress.menuUp = { src, at: Date.now() };
    if (heldMs < MENU_TAP_MS) padAction("menu");
  } else if (a === "lt" || a === "rt") {
    if (padPeekHolds.delete(a)) padSync();
  }
}
function padAction(a) {
  padEnter();
  if (!$("padMenu").hidden) return padMenuAction(a);
  if (a === "menu" || a === "rs") return openPadMenu();
  if ($("importDlg").open) return;
  if ($("overlay").classList.contains("show")) return padOverlayAction(a);
  if (!tiles.length || tileElsFor !== tiles) return;
  const cur = padCursor === null ? null : tiles[padCursor];
  switch (a) {
    case "up": case "down": case "left": case "right": {
      if (!cur) return padSync(true);
      const d = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[a];
      const next = tileInDirection(cur, d[0], d[1]);
      if (next) setCursor(next.id);
      return;
    }
    case "lb": case "rb": {
      const order = readingOrder(freeTiles());
      if (!order.length) return;
      const i = order.indexOf(cur);
      setCursor(order[i < 0 ? 0 : (i + (a === "rb" ? 1 : order.length - 1)) % order.length].id);
      return;
    }
    case "a":
      if (cur && !gameOver && Date.now() - pointerTapTime > 300) { padATime = Date.now(); clickTile(cur.id); }
      return;
    case "b": {
      const last = history[history.length - 1];
      if (!last) { status("Nothing to undo."); return; }
      undo();
      if (tiles[last.id].alive) setCursor(last.id);
      return;
    }
    case "x": { const ids = hint(); if (ids.length) setCursor(ids[0]); return; }
    case "y": reshuffle(); return;
  }
}

/* End screen: left/right pick Undo or New game, A presses it, up/down scroll the album list, B undoes a loss. */
function padOverlayAction(a) {
  const btns = [$("btnOverlayUndo"), $("btnOverlayNew")].filter(b => !b.hidden);
  let i = btns.indexOf(document.activeElement);
  if (i < 0) i = btns.length - 1;
  if (a === "left" || a === "right") btns[(i + (a === "right" ? 1 : btns.length - 1)) % btns.length].focus({ preventScroll: true });
  else if (a === "up" || a === "down") $("sumList").scrollBy(0, a === "down" ? 160 : -160);
  else if (a === "a") btns[i].click();
  else if (a === "b" && !$("btnOverlayUndo").hidden) $("btnOverlayUndo").click();
}

/* Settings panel. Each row drives one of the normal controls and fires its change event, so
   saving, staging (▶ Start) and disabling while covers load all work as with the mouse. */
const PAD_ROWS = [
  { label: () => pendingStart ? "▶ Start with these settings" : "▶ New game", ctl: "btnNew", go: true, act: () => { closePadMenu(); $("btnNew").click(); } },
  { label: "Category", ctl: "genreSel" },
  { label: "Decade", ctl: "decadeSel" },
  { label: "Board size", ctl: "sizeSel", fmt: t => t.replace(/^Board:\s*/, "") },
  { label: "Layout", ctl: "layoutSel" },
  { label: "Copies", ctl: "copiesSel" },
  { label: "Difficulty", ctl: "diffSel" },
  { label: "Side blocking", ctl: "sideBlock" },
  { label: "Auto-pick", ctl: "autoPick", fmt: t => t.replace(/^Auto-pick:?\s*/, "") },
  { label: "Music", ctl: "musSource" },
  { label: () => music.playing ? "Pause music" : "Play music", ctl: "musPlay", show: () => music.mode() === "board", act: () => $("musPlay").click() },
  { label: "Next song", ctl: "musNext", show: () => music.mode() === "board", act: () => $("musNext").click() },
  { label: "Volume", ctl: "musVol", show: () => music.mode() === "board" },
  { label: "Zoom (A fits the board)", value: () => Math.round(zoom * 100) + "%", change: d => setZoom(zoom + d * 0.1), act: () => autoFit() },
  { label: "Reload covers", ctl: "btnReload", act: () => { closePadMenu(); $("btnReload").click(); } },
  { label: "Close", act: () => closePadMenu() },
];
let padRow = 0;
const padRows = () => PAD_ROWS.filter(r => !r.show || r.show());
const rowText = (r, k) => typeof r[k] === "function" ? r[k]() : r[k];
function rowValue(r) {
  if (r.value) return r.value();
  const el = r.ctl && $(r.ctl);
  if (!el) return null;
  if (el.tagName === "SELECT") { const t = el.selectedOptions[0]?.textContent || ""; return r.fmt ? r.fmt(t) : t; }
  if (el.type === "checkbox") return el.checked ? "On" : "Off";
  if (el.type === "range") return Math.round(+el.value * 100) + "%";
  return null;
}
function rowChange(r, d) {
  if (r.change) return r.change(d);
  const el = r.ctl && $(r.ctl);
  if (!el || el.disabled) return;
  if (el.tagName === "SELECT") {
    const n = el.options.length;
    for (let k = 1; k < n; k++) {
      const i = (el.selectedIndex + d * k + n * k) % n;
      if (!el.options[i].disabled) { el.selectedIndex = i; el.dispatchEvent(new Event("change")); return; }
    }
  } else if (el.type === "checkbox") {
    el.checked = !el.checked; el.dispatchEvent(new Event("change"));
  } else if (el.type === "range") {
    el.value = Math.max(+el.min, Math.min(+el.max, Math.round((+el.value + d * 0.1) * 100) / 100));
    el.dispatchEvent(new Event("input"));
  }
}
function rowActivate(r) {
  if (r.ctl && $(r.ctl).disabled) return;
  if (r.act) r.act(); else rowChange(r, 1);
}
function drawPadMenu() {
  const rows = padRows();
  padRow = Math.max(0, Math.min(padRow, rows.length - 1));
  $("padRows").replaceChildren(...rows.map((r, i) => {
    const v = rowValue(r);
    const li = hx("li", { class: [i === padRow ? "on" : "", r.ctl && $(r.ctl).disabled ? "dis" : "", r.go ? "go" : "", v !== null ? "val" : ""].join(" ").trim() },
      hx("span", { class: "pl", text: rowText(r, "label") }),
      v !== null ? hx("span", { class: "pv", text: v }) : null);
    li.onclick = () => { padRow = i; rowActivate(r); if (!$("padMenu").hidden) drawPadMenu(); };
    return li;
  }));
  $("padRows").children[padRow]?.scrollIntoView({ block: "nearest" });
}
function openPadMenu() {
  padRow = 0;
  padPeekHolds.clear();
  setMenuOpen(false);
  $("padMenu").hidden = false;
  clearTimeout(autoTimer); autoTimer = null;            // auto-pick waits while the panel is open
  $("autoBar").classList.remove("run");
  drawPadMenu();
  padSync();
}
function closePadMenu() {
  if ($("padMenu").hidden) return;
  $("padMenu").hidden = true;
  resetAuto();
}
function padMenuAction(a) {
  const rows = padRows(), r = rows[padRow];
  if (a === "up" || a === "down") padRow = (padRow + (a === "down" ? 1 : rows.length - 1)) % rows.length;
  else if (a === "left" || a === "right") rowChange(r, a === "right" ? 1 : -1);
  else if (a === "lb" || a === "rb") padRow = a === "rb" ? rows.length - 1 : 0;
  else if (a === "a") rowActivate(r);
  else if (a === "b" || a === "menu" || a === "rs") return closePadMenu();
  if (!$("padMenu").hidden) drawPadMenu();
}
$("padMenu").addEventListener("click", e => { if (e.target === $("padMenu")) closePadMenu(); });

/* Polling: runs every frame while a pad is connected. Buttons already down when a pad is first
   seen (the press that woke it) or when the page comes back from the back/forward cache only
   wake the highlight; they act once released and pressed again. */
function padRead(p) {
  const held = new Set();
  for (const [i, a] of Object.entries(PAD_BUTTONS)) {
    const b = p.buttons[i];
    if (b && (b.pressed || b.value > 0.5)) held.add(a);
  }
  // Left stick: the stronger axis only, so a slightly diagonal push moves one step. Ignored while
  // the pointer is moving, which is what the stick does in Edge's browsing-controls mode.
  const x = p.axes[0] || 0, y = p.axes[1] || 0;
  if (Math.max(Math.abs(x), Math.abs(y)) > PAD_STICK && Date.now() - pointerMovedAt > 400)
    held.add(Math.abs(x) >= Math.abs(y) ? (x < 0 ? "left" : "right") : (y < 0 ? "up" : "down"));
  return held;
}
function padPoll(now) {
  let pads = [];
  try { pads = navigator.getGamepads ? [...navigator.getGamepads()] : []; } catch (_) {}
  let live = 0;
  for (const p of pads) {
    if (!p || p.connected === false) continue;
    live++;
    const held = padRead(p);
    let prev = padHeld.get(p.index);
    if (!prev) {
      padHeld.set(p.index, prev = new Map([...held].map(a => [a, { since: now, last: now, stale: true }])));
      padEnter();
      continue;
    }
    for (const a of held) {
      const s = prev.get(a);
      if (!s) { prev.set(a, { since: now, last: now }); padPress(a, "pad"); }
      else if (!s.stale && PAD_REPEAT.has(a) && now - s.since > PAD_FIRST_REPEAT && now - s.last > PAD_NEXT_REPEAT) {
        s.last = now; padAction(a);
      }
    }
    for (const [a, s] of prev) if (!held.has(a)) { prev.delete(a); if (!s.stale) padRelease(a, now - s.since, "pad"); }
  }
  for (const i of [...padHeld.keys()]) if (!pads.some(p => p && p.connected !== false && p.index === i)) padHeld.delete(i);
  return live;
}
let padLoop = 0;
function padTick(now) {
  padLoop = 0;
  if (padPoll(now)) padLoop = requestAnimationFrame(padTick);
}
function startPadLoop() { if (!padLoop) padLoop = requestAnimationFrame(padTick); }
addEventListener("gamepadconnected", startPadLoop);
refreshIntro();
addEventListener("pageshow", e => { if (e.persisted) { padHeld.clear(); startPadLoop(); } });
startPadLoop();

/* Keys: Edge's Gamepad* key names always. Arrow keys move the highlight once the controller
   is in use or a tile has keyboard focus (otherwise they scroll as before); Enter/Space take
   the highlighted tile; in the settings panel Enter/Escape work too. Form controls keep
   their own keys. */
document.addEventListener("keydown", e => {
  if (e.ctrlKey || e.metaKey || e.altKey || $("importDlg").open) return;
  const menuOpen = !$("padMenu").hidden;
  let a = PAD_KEYS[e.key];
  if (!a) {
    if (!menuOpen && e.target.closest?.("input, select, textarea, button, a, dialog")) return;
    if (menuOpen || padOn || e.target.closest?.(".tile")) a = ARROW_KEYS[e.key];
    if (!a && menuOpen) a = e.key === "Enter" || e.key === " " ? "a" : e.key === "Escape" || e.key === "Backspace" ? "b" : null;
    if (!a && padOn && (e.key === "Enter" || e.key === " ") && !e.target.closest?.(".tile")) a = "a";
    if (!a) return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (a === "menu" || a === "lt" || a === "rt") { if (!e.repeat) { keyDownAt[e.key] = Date.now(); padPress(a, "key"); } return; }
  if (e.repeat && !PAD_REPEAT.has(a)) return;
  if (e.repeat) padAction(a); else padPress(a, "key");
}, true);
document.addEventListener("keyup", e => {
  const a = PAD_KEYS[e.key];
  if (a === "menu" || a === "lt" || a === "rt") {
    e.preventDefault();
    padRelease(a, Date.now() - (keyDownAt[e.key] || Date.now()), "key");
  }
}, true);

let bootId = 0;
async function boot(force = false) {
  const my = ++bootId;
  applyBoardSize();
  const genre = $("genreSel").value, decade = $("decadeSel").value;
  const need = SMALL_BOARD ? 32 : FACES_NEEDED;
  document.querySelectorAll("#menuPanel button, #menuPanel select").forEach(b => b.disabled = true);
  try {
    const pool = await loadPool(genre, decade, need, force);
    if (my !== bootId) return;                    // the filter changed while loading
    if (pool.length < MIN_ALBUMS) {
      status(`Only ${pool.length} albums with cover art for ${filterLabel() || "this filter"}. Pick another category or decade.`);
      return;
    }
    covers = pool;
    newGame();
    const pairsPerAlbum = +$("copiesSel").value / 2;
    if (pool.length * pairsPerAlbum < tiles.length / 2)
      status(`Only ${pool.length} albums for ${filterLabel() || "this filter"}, so some repeat on this board.`);
  } catch (e) {
    console.error(e);
    status(`Couldn't load covers (${e.message}). Use Reload covers to try again.`);
  } finally {
    if (my === bootId) {
      document.querySelectorAll("#menuPanel button, #menuPanel select").forEach(b => b.disabled = false);
      $("btnUndo").disabled = !history.length;
    }
  }
}
renderTray();
boot();
</script>
</body>
</html>
