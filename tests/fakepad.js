/* Test helper: a fake "standard" gamepad (Xbox button layout) behind navigator.getGamepads().
   Load it before the game's script: Playwright add_init_script, or eval in jsdom's beforeParse.
     fakePad.connect()            plug it in (fires gamepadconnected)
     fakePad.press("a") / fakePad.release("a")
     fakePad.stick(x, y)          left stick, -1..1
   Button names: a b x y lb rb lt rt view menu ls rs up down left right. */
(() => {
  const IDX = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, view: 8, menu: 9, ls: 10, rs: 11, up: 12, down: 13, left: 14, right: 15 };
  const pad = {
    id: "Fake Xbox controller (STANDARD GAMEPAD)", index: 0, connected: false, mapping: "standard", timestamp: 0,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
    axes: [0, 0, 0, 0],
  };
  const set = (name, on) => {
    const b = pad.buttons[IDX[name]];
    if (!b) throw new Error("fakePad: no button " + name);
    b.pressed = b.touched = on; b.value = on ? 1 : 0; pad.timestamp++;
  };
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad.connected ? pad : null, null, null, null] });
  window.fakePad = {
    pad,
    connect() {
      pad.connected = true;
      const e = new Event("gamepadconnected");
      Object.defineProperty(e, "gamepad", { value: pad });
      window.dispatchEvent(e);
    },
    press: name => set(name, true),
    release: name => set(name, false),
    stick(x, y) { pad.axes[0] = x; pad.axes[1] = y; pad.timestamp++; },
  };
})();
