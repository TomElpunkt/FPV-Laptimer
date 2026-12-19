// Live view for the pilots' phones (web/live/index.html): the setup tile with the
// two QR codes, and the times sent to the starter's server once a second. The
// server opens its read-only LAN listener only while this is switched on.
import { qrSvg } from "./qr.js";

const KEY = "fpvsbg.live";   // { on, ssid, pass, ip }

// The Windows server reads plain ASCII: everything else as \uXXXX.
const ascii = s => s.replace(/[\u007f-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
// special characters in a Wi-Fi QR code
const wifiEsc = s => s.replace(/([\\;,:"])/g, "\\$1");

export class LiveView {
  // snapshot(): what the phones show; t(key): texts
  constructor({ snapshot, t }) {
    this.snapshot = snapshot;
    this.t = t;
    this.cfg = Object.assign({ on: false, ssid: "", pass: "", ip: "" },
      (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })());
    this.info = null;      // { port, ips, busy } from the server
    this.failed = false;
    this.sending = false;
    const $ = id => document.getElementById(id);
    this.el = { card: $("liveCard"), chk: $("chkLive"), body: $("liveBody"), ssid: $("liveSsid"), pass: $("livePass"),
      ipRow: $("liveIpRow"), ip: $("liveIp"), url: $("liveUrl"), qrWifi: $("qrWifi"), qrPage: $("qrPage"),
      wifiBox: $("qrWifiBox"), status: $("liveStatus"), big: $("qrDlg"), bigBody: $("qrBig") };
    this.el.chk.onchange = e => { this.cfg.on = e.target.checked; this.save(); if (!this.cfg.on) this.off(); this.render(); this.send(); };
    this.el.ssid.onchange = e => { this.cfg.ssid = e.target.value.trim(); this.save(); this.render(); };
    this.el.pass.onchange = e => { this.cfg.pass = e.target.value; this.save(); this.render(); };
    this.el.ip.onchange = e => { this.cfg.ip = e.target.value; this.save(); this.render(); };
    for (const box of [this.el.qrWifi, this.el.qrPage]) box.onclick = () => this.enlarge();
    this.el.big.onclick = e => { if (!e.target.closest("[data-print]")) this.el.big.hidden = true; else window.print(); };
    addEventListener("keydown", e => { if (e.key === "Escape") this.el.big.hidden = true; });
    setInterval(() => this.send(), 1000);
  }

  save() { try { localStorage.setItem(KEY, JSON.stringify(this.cfg)); } catch (e) {} }

  async post(on, body = "") {
    const r = await fetch("/__live", { method: "POST", headers: { "X-Timer-Live": on ? "1" : "0" }, body, keepalive: !on, signal: AbortSignal.timeout(4000) });   // never stuck "sending"
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }

  async send() {
    if (!this.cfg.on || this.sending || this.el.card.hidden) return;
    this.sending = true;
    this.sentAt = performance.now();
    const was = JSON.stringify([this.info, this.failed]);
    try {
      this.info = await this.post(true, ascii(JSON.stringify(this.snapshot())));
      this.failed = false;
    } catch (e) { this.failed = true; }
    this.sending = false;
    if (JSON.stringify([this.info, this.failed]) !== was) this.render();
  }

  // Called for every record from the receiver: in a covered window the browser
  // slows timers down (to one a minute after a while), but not the USB data.
  tick() {
    if (performance.now() - (this.sentAt || 0) >= 1000) this.send();
  }

  off() {
    this.info = null;
    this.post(false).catch(() => {});
  }

  url() {
    const ips = this.info?.ips || [];
    const ip = ips.includes(this.cfg.ip) ? this.cfg.ip : ips[0];
    return ip ? `http://${ip}:${this.info.port}/` : "";
  }

  render() {
    const e = this.el, c = this.cfg;
    e.chk.checked = c.on;
    e.body.hidden = !c.on;
    if (document.activeElement !== e.ssid) e.ssid.value = c.ssid;
    if (document.activeElement !== e.pass) e.pass.value = c.pass;
    const ips = this.info?.ips || [];
    e.ipRow.hidden = ips.length < 2;
    e.ip.innerHTML = ips.map(ip => `<option>${ip}</option>`).join("");
    if (ips.includes(c.ip)) e.ip.value = c.ip;
    const url = this.info && !this.info.busy ? this.url() : "";
    e.url.textContent = url;
    e.qrPage.innerHTML = url ? qrSvg(url) : "";
    const wifi = c.ssid ? qrSvg(`WIFI:T:${c.pass ? "WPA" : "nopass"};S:${wifiEsc(c.ssid)};${c.pass ? `P:${wifiEsc(c.pass)};` : ""};`) : "";
    e.wifiBox.hidden = !wifi;
    e.qrWifi.innerHTML = wifi;
    e.status.textContent = !c.on ? "" : this.failed ? this.t("live.failed") : !this.info ? this.t("live.starting")
      : this.info.busy ? this.t("live.busy") : !url ? this.t("live.noNet") : "";
  }

  // both codes large, to hold up or to print
  enlarge() {
    const part = (label, svg, text) => svg ? `<figure><figcaption>${label}</figcaption>${svg}<small></small></figure>` : "";
    this.el.bigBody.innerHTML = part(this.t("live.qrWifi"), this.el.qrWifi.innerHTML) + part(this.t("live.qrPage"), this.el.qrPage.innerHTML);
    const texts = [this.el.wifiBox.hidden ? null : this.cfg.ssid, this.url()].filter(Boolean);
    this.el.bigBody.querySelectorAll("small").forEach((s, i) => { s.textContent = texts[i] || ""; });
    this.el.big.hidden = false;
  }
}
