// Simulated start ramp for ?sim: a stand-in for Web Bluetooth and a small picture of
// the four pads at the bottom left. window.__rampDrop() cuts the link for a moment.
(() => {
  let box, pads, label, timer, max = 128, dead = false;
  const log = window.__rampLog = [];

  function build() {
    box = document.createElement("div");
    box.id = "fakeRamp";
    box.style.cssText = "position:fixed;left:10px;bottom:10px;z-index:60;background:#000;border:1px solid #333;border-radius:8px;padding:8px;font:11px monospace;color:#999;pointer-events:none";
    box.innerHTML = '<div style="display:flex;gap:4px">' + '<i style="width:34px;height:12px;border-radius:3px;background:#111"></i>'.repeat(4) + "</div><div></div>";
    document.body.append(box);
    pads = [...box.querySelectorAll("i")];
    label = box.lastElementChild;
  }
  const paint = colors => pads.forEach((p, i) => { p.style.background = `rgb(${colors[i] || colors[0]})`; });

  function render(b) {
    if (!box) build();
    clearTimeout(timer);
    if (b[0] === 6) { max = b[1]; return; }
    const idle = () => { paint([[90, 0, 150]]); label.textContent = "IDLE"; };
    if (b[0] === 1) idle();
    else if (b[0] === 2) { paint([0, 1, 2, 3].map(p => [...b.slice(1 + 3 * p, 4 + 3 * p)])); label.textContent = "PREVIEW"; }
    else if (b[0] === 3) { paint([[255, 0, 0]]); label.textContent = "COUNT " + b[1]; }
    else if (b[0] === 4) { paint([[0, 255, 0]]); label.textContent = "GO"; }
    else if (b[0] === 5) { paint([[255, 255, 255]]); label.textContent = "FINISH"; timer = setTimeout(idle, 5000); }
  }

  const chr = {
    async writeValueWithoutResponse(v) {
      if (dead) throw new Error("disconnected");
      const b = [...v];
      log.push(b);
      render(b);
    },
  };
  const device = Object.assign(new EventTarget(), {
    name: "RaceTimer-Rampe (sim)",
    gatt: {
      async connect() {
        if (dead) throw new Error("out of range");
        return { getPrimaryService: async () => ({ getCharacteristic: async () => chr }) };
      },
      disconnect() {},
    },
  });
  window.__fakeBluetooth = { requestDevice: async () => device };
  window.__rampDrop = (ms = 5000) => {
    dead = true;
    device.dispatchEvent(new Event("gattserverdisconnected"));
    setTimeout(() => { dead = false; }, ms);
  };
})();
