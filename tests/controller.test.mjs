// Controller (Gamepad API) checks in jsdom, with a fake Xbox pad from tests/fakepad.js. No browser needed.
// Usage: node tools/build.mjs && npm i --no-save jsdom && node tests/controller.test.mjs
// (Or point JSDOM_FROM at a folder whose node_modules has jsdom.)
// jsdom does no layout, so this checks behaviour (highlight, buttons, settings panel), not looks.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(process.env.JSDOM_FROM ? join(process.env.JSDOM_FROM, "noop.js") : import.meta.url);
const { JSDOM, VirtualConsole } = require("jsdom");

const html = readFileSync(join(root, "index.html"), "utf8");
const fakePad = readFileSync(join(root, "tests", "fakepad.js"), "utf8");
const pageErrors = [];
const vc = new VirtualConsole();
vc.on("jsdomError", e => { if (!/Not implemented/.test(e.message)) pageErrors.push(e.message); });

const dom = new JSDOM(html, {
  url: "http://localhost/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc,
  beforeParse(w) {
    w.matchMedia = q => ({ matches: /min-width/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    w.Element.prototype.scrollIntoView = function () {};
    w.Element.prototype.scrollBy = function () {};
    w.Element.prototype.scrollTo = function () {};
    w.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
    w.HTMLMediaElement.prototype.pause = function () {};
    w.URL.createObjectURL = () => "blob:fake";
    w.eval(fakePad);
  },
});
const w = dom.window;
const ev = src => w.eval(src);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tap = async (name, hold = 60) => { w.fakePad.press(name); await sleep(hold); w.fakePad.release(name); await sleep(60); };
const key = (type, k, target = w.document.body) => {
  const e = new w.KeyboardEvent(type, { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
};
const pointer = (type, props = {}) => {
  const e = new w.Event(type, { bubbles: true, cancelable: true });
  for (const [k, v] of Object.entries(props)) Object.defineProperty(e, k, { value: v });
  w.document.dispatchEvent(e);
};

let failed = 0;
const check = (name, ok, detail = "") => {
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? `  (${detail})` : ""));
  if (!ok) failed++;
};

for (let i = 0; i < 200 && !ev("tiles.length"); i++) await sleep(50);
check("board dealt", ev("tiles.length") > 0);
check("no highlight before a controller is used", !ev("document.body.classList.contains('padMode')"));

// A held while the pad is first seen only wakes it: no tile taken
w.fakePad.press("a"); w.fakePad.connect(); await sleep(100);
w.fakePad.release("a"); await sleep(100);
check("controller wakes the highlight", ev("document.body.classList.contains('padMode')"));
check("the press that woke the pad takes nothing", ev("tray.length === 0 && tiles.every(t => t.alive)"));
check("status explains the buttons", /Controller/.test(ev("$('status').textContent")));
const cur = () => ev("padCursor");
check("highlight sits on a free tile", ev("document.querySelectorAll('.tile.padCursor').length === 1 && isFree(tiles[padCursor])"));
check("highlight starts at the first free tile in reading order", cur() === ev("readingOrder(freeTiles())[0].id"));

// Directions: each press lands on the tile tileInDirection() picks, in that direction, and only on free tiles
for (const [dir, dx, dy] of [["right", 1, 0], ["down", 0, 1], ["left", -1, 0], ["up", 0, -1], ["right", 1, 0]]) {
  const before = cur();
  const expect = ev(`(() => { const t = tileInDirection(tiles[${before}], ${dx}, ${dy}); return t ? t.id : ${before}; })()`);
  await tap(dir);
  const ok = ev(`(() => { const a = tileCentre(tiles[${before}]), b = tileCentre(tiles[padCursor]);
    return padCursor === ${before} || ((b.x - a.x) * ${dx} + (b.y - a.y) * ${dy}) >= 0.5; })()`);
  check(`D-pad ${dir} moves the highlight that way`, cur() === expect && ok && ev("isFree(tiles[padCursor])"), `${before} -> ${cur()}`);
}

// LB / RB step through free tiles in reading order, and holding repeats
{
  const order = ev("readingOrder(freeTiles()).map(t => t.id)");
  const i = order.indexOf(cur());
  await tap("rb");
  check("RB steps to the next free tile", cur() === order[(i + 1) % order.length]);
  await tap("lb");
  check("LB steps back", cur() === order[i]);
  w.fakePad.press("rb"); await sleep(760); w.fakePad.release("rb"); await sleep(60);
  const steps = (order.indexOf(cur()) - i + order.length) % order.length;
  check("holding RB repeats", steps >= 3, `${steps} steps in 760 ms over ${order.length} free tiles`);
}

// Left stick works like the D-pad, the stronger axis only
{
  const before = cur();
  const expect = ev(`(() => { const t = tileInDirection(tiles[${before}], -1, 0); return t ? t.id : ${before}; })()`);
  w.fakePad.stick(-0.9, 0.3); await sleep(80); w.fakePad.stick(0, 0); await sleep(60);
  check("left stick moves the highlight", cur() === expect, `${before} -> ${cur()}`);
}

// A takes the highlighted tile; the highlight moves to a free tile
{
  const id = cur(), trayBefore = ev("tray.length");
  await tap("a");
  check("A takes the highlighted tile", !ev(`tiles[${id}].alive`) && ev("history.length") === 1 && ev("history[0].id") === id);
  check("tray took it (or matched it)", ev("tray.length") === trayBefore + 1 || ev("matchedLog.length") === 1);
  check("highlight moves to another free tile", cur() !== id && ev("isFree(tiles[padCursor])"));
  // B undoes and highlights the tile that came back
  await tap("b");
  check("B undoes the move", ev(`tiles[${id}].alive`) && ev("history.length") === 0 && ev("tray.length") === trayBefore);
  check("B puts the highlight on the restored tile", cur() === id);
  await tap("b");
  check("B with nothing to undo says so", /Nothing to undo/.test(ev("$('status').textContent")));
}

// X hints and jumps there; Y shuffles
await tap("x");
check("X hints and the highlight jumps to the hinted tile", ev("tileEls[padCursor].classList.contains('hint')") || /No (safe move|match)/.test(ev("$('status').textContent")));
{
  const faces = ev("tiles.map(t => t.face).join()");
  await tap("y");
  check("Y shuffles", /Shuffled/.test(ev("$('status').textContent")) && ev("tiles.map(t => t.face).join()") !== faces);
}

// Hold LT: the highlighted tile lifts and what it would uncover glows; release puts it back
{
  const lifter = ev("freeTiles().find(t => uncoveredBy(t.id).length)?.id ?? null");
  if (lifter !== null) ev(`setCursor(${lifter})`);   // a tile that is on top of something
  w.fakePad.press("lt"); await sleep(80);
  const n = ev("uncoveredBy(padCursor).length");
  check("holding LT lifts the highlighted tile", ev("tileEls[padCursor].classList.contains('lifted')"));
  check("…and shows the tiles it would uncover", ev("document.querySelectorAll('.tile.padPeek').length") === n && (lifter === null || n > 0), `${n} tiles`);
  w.fakePad.release("lt"); await sleep(80);
  check("releasing LT ends the peek", ev("document.querySelectorAll('.tile.lifted, .tile.padPeek').length") === 0);
}

// Menu: holding it belongs to Edge (no panel); a short press opens settings
w.fakePad.press("menu"); await sleep(800); w.fakePad.release("menu"); await sleep(80);
check("holding Menu does not open settings", ev("$('padMenu').hidden"));
await tap("menu");
check("tapping Menu opens settings", !ev("$('padMenu').hidden"));
check("settings list every option", ev("$('padRows').children.length") >= 14, `${ev("$('padRows').children.length")} rows`);
check("first row is New game", /New game/.test(ev("$('padRows').children[0].textContent")));
{
  const tilesBefore = ev("tiles.map(t => t.face).join()");
  const diffBefore = ev("$('diffSel').value");
  for (let i = 0; i < 6; i++) await tap("down");
  check("down moves to Difficulty", /Difficulty/.test(ev("document.querySelector('#padRows .on').textContent")));
  await tap("right");
  check("right changes the setting", ev("$('diffSel').value") !== diffBefore);
  check("change is staged, not dealt", ev("pendingStart") && ev("tiles.map(t => t.face).join()") === tilesBefore);
  check("first row turns into Start", /Start with these settings/.test(ev("$('padRows').children[0].textContent")));
  await tap("down");
  const side = ev("$('sideBlock').checked");
  await tap("a");
  check("A toggles Side blocking", ev("$('sideBlock').checked") === !side);
  await tap("a");
  await tap("down");
  // auto-pick waits while settings are open
  await tap("right");
  check("Auto-pick changed from the panel", ev("$('autoPick').value") !== "0");
  check("auto-pick timer waits while settings are open", ev("autoTimer") === null);
  await tap("left");
  check("Auto-pick back to off", ev("$('autoPick').value") === "0");
  await tap("lb");
  check("LB jumps to the top row", /Start with these settings/.test(ev("document.querySelector('#padRows .on').textContent")));
  const newDiff = ev("$('diffSel').value");
  await tap("a");
  for (let i = 0; i < 100 && ev("pendingStart || !tiles.length"); i++) await sleep(50);
  await sleep(200);
  check("A on Start closes the panel and deals", ev("$('padMenu').hidden") && !ev("pendingStart") && ev("$('diffSel').value") === newDiff);
  check("highlight is on the new board", ev("padCursor !== null && padFor === tiles && isFree(tiles[padCursor])"));
}
await tap("rs");
check("right-stick click also opens settings", !ev("$('padMenu').hidden"));
await tap("b");
check("B closes settings", ev("$('padMenu').hidden"));
ev("$('autoPick').value = '15'; $('autoPick').dispatchEvent(new Event('change'))");
check("auto-pick timer runs during play", ev("autoTimer") !== null);
await tap("menu");
check("auto-pick timer pauses when settings open", ev("autoTimer") === null);
await tap("b");
check("auto-pick timer restarts when settings close", ev("autoTimer") !== null);
ev("$('autoPick').value = '0'; $('autoPick').dispatchEvent(new Event('change'))");

// Edge's Gamepad* key events drive it too, and a press that arrives both ways counts once
{
  const before = cur();
  const e = key("keydown", "GamepadRightShoulder");
  const order = ev("readingOrder(freeTiles()).map(t => t.id)");
  check("Gamepad key events work", cur() === order[(order.indexOf(before) + 1) % order.length] && e.defaultPrevented);
  key("keyup", "GamepadRightShoulder");
  const mid = cur();
  key("keydown", "GamepadLeftShoulder"); w.fakePad.press("lb"); await sleep(80); w.fakePad.release("lb"); key("keyup", "GamepadLeftShoulder"); await sleep(60);
  check("same press from key event and pad counts once", cur() === order[(order.indexOf(mid) - 1 + order.length) % order.length]);
  key("keydown", "GamepadMenu"); key("keyup", "GamepadMenu");
  check("GamepadMenu key opens settings", !ev("$('padMenu').hidden"));
  key("keydown", "Escape");
  check("Escape closes settings", ev("$('padMenu').hidden"));
}

// Pointer takes over: a press or a real mouse move hides the highlight
pointer("pointerdown");
check("pointer press hides the highlight", !ev("document.body.classList.contains('padMode')"));
{
  const e = key("keydown", "ArrowRight");
  check("arrow keys still scroll when the pad isn't in use", !e.defaultPrevented);
}
await tap("down");
check("pad brings the highlight back", ev("document.body.classList.contains('padMode')"));
pointer("pointermove", { movementX: 60, movementY: 0 });
check("mouse movement hides the highlight", !ev("document.body.classList.contains('padMode')"));
{
  const before = cur();
  w.fakePad.stick(0.9, 0); await sleep(80); w.fakePad.stick(0, 0); await sleep(60);
  check("stick is ignored while the pointer is moving (Edge browsing mode)", cur() === before && !ev("document.body.classList.contains('padMode')"));
}
await sleep(450);
await tap("down");
{
  const before = cur();
  const expect = ev(`(() => { const t = tileInDirection(tiles[${before}], 1, 0); return t ? t.id : ${before}; })()`);
  const e = key("keydown", "ArrowRight");
  check("arrow keys drive the highlight once the pad is in use", e.defaultPrevented && cur() === expect);
}

// End screen: lose with four unmatched tiles, B undoes; win, A starts a new game
await tap("up");
ev(`(() => { for (let k = 0; k < 10 && !gameOver; k++) { const a = aliveSet();
  const t = tiles.find(t => t.alive && freeWith(t, a) && !tray.some(j => tiles[j].face === t.face));
  if (!t) break; clickTile(t.id); } })()`);
check("loss shows the end screen", ev("gameOver && $('overlay').classList.contains('show')") && ev("$('overlayText').textContent") === "Tray full");
await tap("left");
check("left/right move between Undo and New game", ev("document.activeElement === $('btnOverlayUndo')"));
await tap("right");
await tap("a");
check("A on the end screen starts a new game", !ev("gameOver") && !ev("$('overlay').classList.contains('show')"));
ev(`(() => { for (let k = 0; k < 10 && !gameOver; k++) { const a = aliveSet();
  const t = tiles.find(t => t.alive && freeWith(t, a) && !tray.some(j => tiles[j].face === t.face));
  if (!t) break; clickTile(t.id); } })()`);
await tap("b");
check("B on a loss undoes the last move", !ev("gameOver") && ev("tray.length") === 3);
ev(`(() => { for (let i = 0; i < 400; i++) { if (gameOver) return; const id = bestMove(); if (id === null) { undo(); undo(); return; } clickTile(id); } })()`);
for (let i = 0; i < 3 && !ev("gameOver && $('overlayText').textContent === 'Cleared!'"); i++) {
  ev("$('btnOverlayNew').click()"); await sleep(200);
  ev(`(() => { for (let i = 0; i < 400 && !gameOver; i++) { const id = bestMove(); if (id === null) return; clickTile(id); } })()`);
}
if (ev("$('overlayText').textContent") === "Cleared!") {
  await tap("left");
  check("win screen keeps focus on New game (Undo hidden)", ev("document.activeElement === $('btnOverlayNew')"));
  await tap("a");
  check("A on the win screen starts a new game", !ev("gameOver"));
} else console.log("SKIP win screen (bot did not clear a board in 4 tries)");

check("no page errors", !pageErrors.length, pageErrors.join("; "));
console.log(failed ? `${failed} check(s) failed` : "All controller checks passed");
w.close();
process.exit(failed ? 1 : 0);
