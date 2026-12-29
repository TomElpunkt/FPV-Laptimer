// Start ramp (ESP32-C5 with LEDs, sketch RaceTimerRampe) over Web Bluetooth.
// Protocol v1, short writes to one characteristic:
//   01 idle · 02 (r g b)x4 preview · 03 n count · 04 go · 05 finish · 06 max brightness
// The timer never waits for the ramp: a heat runs with or without it.
export const SERVICE_UUID = "65976425-fdb7-4b39-b9c0-42daa0923faf";
export const CMD_UUID = "bb6aef24-0945-4273-97b1-bd889c5e7591";

const KEY = "fpvsbg.ramp";   // { brightness: percent }
const MAX_LEVEL = 128;       // 100 % here: half of full LED power, what the ramp's supply is built for
const PADS = 4;
const PREVIEW_COLOR = [255, 180, 0];   // heat on show: all pads yellow
const RETRY_MS = 2000;
const FINISH_MS = 5000;      // how long the sketch blinks the finish white
const CONNECT_TIMEOUT_MS = 8000;
const timeout = (p, ms) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

export class Ramp {
  constructor() {
    this.bt = window.__fakeBluetooth || navigator.bluetooth || null;   // __fakeBluetooth: ?sim
    this.cfg = Object.assign({ brightness: 100 },
      (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })());
    this.state = "off";       // off | connecting | ok | lost
    this.failed = false;      // the last connect from the button did not work
    this.device = null;
    this.chr = null;
    this.scene = [0x01];      // what the ramp should show: sent again after a reconnect
    this.queue = Promise.resolve();
    this.testNo = 0;
    this.finishUntil = 0;
    this.onchange = () => {};
    this.lostHandler = () => this.lost();
  }

  get supported() { return !!this.bt; }

  setState(s) { this.state = s; this.onchange(s); }

  // From a click: Chrome shows its device list.
  async connect() {
    if (!this.bt || this.state === "connecting") return;
    this.failed = false;
    let device;
    try { device = await this.bt.requestDevice({ filters: [{ services: [SERVICE_UUID] }] }); }
    catch (e) { if (e.name !== "NotFoundError") { this.failed = true; this.onchange(this.state); } return; }   // NotFoundError: dialog closed
    this.disconnect();
    this.device = device;
    device.addEventListener("gattserverdisconnected", this.lostHandler);
    this.setState("connecting");
    for (let i = 0; i < 3; i++) {
      try { await this.open(device); return; }
      catch (e) {
        if (this.device !== device) return;
        if (i === 2) {
          this.disconnect();
          this.failed = true;
          this.onchange(this.state);
          return;
        }
        await new Promise(r => setTimeout(r, 1000));
        if (this.device !== device) return;
      }
    }
  }

  async open(device) {
    try {
      const server = await timeout(device.gatt.connect(), CONNECT_TIMEOUT_MS);
      const service = await timeout(server.getPrimaryService(SERVICE_UUID), CONNECT_TIMEOUT_MS);
      const chr = await timeout(service.getCharacteristic(CMD_UUID), CONNECT_TIMEOUT_MS);
      if (this.device !== device) return;
      if (device.gatt.connected === false) throw new Error("dropped");
      this.chr = chr;
      this.setState("ok");
      this.write([0x06, this.level()]);
      this.write(this.scene);
    } catch (e) {
      if (this.device === device) { try { device.gatt.disconnect(); } catch (e2) {} }
      throw e;
    }
  }

  // Power or range lost: try again by itself, no click needed while the page stays open.
  async lost() {
    const device = this.device;
    if (!device || this.state !== "ok") return;
    this.chr = null;
    this.setState("lost");
    while (this.device === device && this.state === "lost") {
      await new Promise(r => setTimeout(r, RETRY_MS));
      if (this.device !== device) return;
      try { await this.open(device); } catch (e) {}
    }
  }

  disconnect() {
    const device = this.device;
    this.device = null;
    this.chr = null;
    if (device) {
      device.removeEventListener("gattserverdisconnected", this.lostHandler);
      try { device.gatt.disconnect(); } catch (e) {}
    }
    this.setState("off");
  }

  // One write at a time (GATT allows no more), in the order of the calls.
  write(bytes) {
    this.queue = this.queue.then(async () => {
      if (!this.chr) return;
      await this.chr.writeValueWithoutResponse(new Uint8Array(bytes));
    }).catch(() => {});
    return this.queue;
  }

  show(bytes, keep = bytes) {
    this.testNo++;
    this.scene = keep;
    this.finishUntil = bytes[0] === 0x05 ? performance.now() + FINISH_MS : 0;
    return this.write(bytes);
  }

  idle() { return this.show([0x01]); }
  // back in the setup: idle, but let a finish light up to its end
  rest() { return performance.now() < this.finishUntil ? this.queue : this.idle(); }
  preview() { return this.show([0x02, ...Array(PADS).fill(PREVIEW_COLOR).flat()]); }
  count(n) { return this.show([0x03, n]); }
  go() { return this.show([0x04]); }
  finish() { return this.show([0x05], [0x01]); }   // the ramp goes back to idle by itself

  level() { return Math.round(this.cfg.brightness / 100 * MAX_LEVEL); }
  setBrightness(percent) {
    this.cfg.brightness = percent;
    try { localStorage.setItem(KEY, JSON.stringify(this.cfg)); } catch (e) {}
    return this.write([0x06, this.level()]);
  }

  // Test button: 3-2-1-GO as in a race, then idle. Any other command ends it.
  async testStart() {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    let me = this.testNo;
    for (const send of [() => this.count(3), () => this.count(2), () => this.count(1), () => this.go()]) {
      if (me !== this.testNo) return;
      send();
      me = this.testNo;
      await wait(1000);
    }
    await wait(2000);
    if (me === this.testNo) this.idle();
  }
}
