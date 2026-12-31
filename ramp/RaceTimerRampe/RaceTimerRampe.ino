// RaceTimer-Rampe – LED-Steuerung der Startrampe auf einem Seeed XIAO ESP32-C5.
//
// Steuerung per Web Bluetooth (Protokoll v1) und optional per WLAN/HTTP-API
// (REST-API /api/v1/* sowie FPVGate-Webhook-Endpunkte, siehe ramp/README.md):
//   01                     IDLE        gedimmtes Violett
//   02 (r g b) x 4         PREVIEW     Pad 1 bis 4 in den übergebenen Farben, Schwarz = aus
//   03 n                   COUNT       roter Puls (n = 3, 2, 1)
//   04                     GO          Grün, 3 s voll, dann gedimmt
//   05                     FINISH      Weiß blinkt 5 s im 200-ms-Takt, danach IDLE
//   06 max                 BRIGHTNESS  Obergrenze 0..255
//
// WLAN ist optional: Sind weder WIFI_SSID noch NVS-Zugangsdaten (über BLE-Characteristic
// WIFI_UUID konfigurierbar) gesetzt, bleibt WLAN komplett aus und nur Bluetooth läuft.
//
// Hardware (alles 5 V):
//   WS2812B-8-Sticks (8 LEDs, 62 x 12 mm), je Pad 2 Sticks = 16 LEDs, 4 Pads in Reihe. Datenpfad:
//   ESP32 LED_PIN -> 74AHCT125 (Pegelwandler 3,3 V -> 5 V) -> 330 Ohm -> DIN.
//   1000 uF Kondensator am Einspeisepunkt der Sticks.
//   Die LEDs werden nie über den ESP32 versorgt: Sie hängen an eigenen 5-V-Modulen,
//   mit dem ESP32 teilen sie nur die Masse. Der ESP32 liefert nur das Datensignal.
//   Die USB-Lüfter hängen fest an ihren 5-V-Modulen und laufen immer.
//
// Benötigt: Arduino-Core esp32 (Espressif) ab 3.3 mit ESP32-C5-Unterstützung,
//           NimBLE-Arduino 2.x (h2zero), Adafruit NeoPixel.
//           (WiFi, WebServer, ESPmDNS und Preferences sind im esp32-Core enthalten.)
// Board:    ESP32C5 Dev Module.
// Die beiliegende 2,4-GHz-Antenne des XIAO muss angesteckt sein, sonst bricht Bluetooth/WLAN ab.
// Die Finish-Dauer (5000 ms in OP_FINISH) muss zu FINISH_MS in web/timer/ramp.js passen.

#include <NimBLEDevice.h>
#include <Adafruit_NeoPixel.h>
#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <ctype.h>
#include <stdlib.h>

// ---- Hardware: an den Aufbau anpassen -----------------------------------
// GPIO5 ist laut ESP32-C5-Datenblatt kein Strapping- und kein USB-Pin. Er ist zwar
// JTAG (MTDO), das stört aber nur bei einem externen JTAG-Adapter.
#define LED_PIN       5
#define PADS          4
#define LEDS_PER_PAD  16      // 2 WS2812B-8-Sticks je Pad
#define NUM_LEDS      (PADS * LEDS_PER_PAD)

// ---- WLAN & HTTP-API (optional) -----------------------------------------
// Leer lassen für reinen Bluetooth-Betrieb. Alternativ zur Laufzeit per BLE
// (Characteristic WIFI_UUID, Format "SSID\nPASSWORT") oder POST /api/v1/wifi setzen.
#define WIFI_SSID     ""
#define WIFI_PASS     ""
#define MDNS_HOST     "racetimer-rampe"
#define HTTP_PORT     80

// ---- Protokoll -----------------------------------------------------------
#define PROTO_VERSION 1
#define FW_MAJOR      1
#define FW_MINOR      1
static const char *DEVICE_NAME  = "RaceTimer-Rampe";
static const char *SERVICE_UUID = "65976425-fdb7-4b39-b9c0-42daa0923faf";
static const char *CMD_UUID     = "bb6aef24-0945-4273-97b1-bd889c5e7591";
static const char *STATE_UUID   = "535a5ff0-5993-4383-88cd-ed3633dd71c7";
static const char *WIFI_UUID    = "8f1c7e3a-2b4d-4c9a-9e01-7d5f3a6b8c20";

enum Op : uint8_t {
  OP_IDLE = 0x01, OP_PREVIEW = 0x02, OP_COUNT = 0x03, OP_GO = 0x04,
  OP_FINISH = 0x05, OP_BRIGHTNESS = 0x06
};

// ---- Zustand -------------------------------------------------------------
Adafruit_NeoPixel strip(NUM_LEDS, LED_PIN, NEO_GRB + NEO_KHZ800);
NimBLECharacteristic *stateChr = nullptr;
NimBLECharacteristic *wifiChr  = nullptr;

WebServer httpServer(HTTP_PORT);
Preferences prefs;

struct Msg { uint8_t len; uint8_t b[20]; };
QueueHandle_t inbox;                    // BLE/HTTP -> loop(), damit die LEDs nur in loop() angefasst werden

struct WifiConfigReq {
  char ssid[33];
  char pass[65];
};
QueueHandle_t wifiInbox;                // BLE/HTTP -> loop() für NVS-Speicherung und WLAN-Neustart

uint8_t  scene      = OP_IDLE;
uint32_t sceneStart = 0;                // millis() beim Szenenwechsel
uint8_t  padColor[PADS][3] = {};        // PREVIEW-Farben
uint8_t  maxBright  = 80;               // Obergrenze, schont Netzteil und Augen
volatile bool justConnected = false;
uint32_t connectFlashUntil = 0;
esp_reset_reason_t resetReason = ESP_RST_UNKNOWN;
uint32_t diagUntil = 0;                 // Diagnose: Pad 1 nach Brownout rot, nach Absturz/Watchdog gelb

char wifiSsid[33] = "";
char wifiPass[65] = "";
bool wifiEnabled  = false;
bool wifiUp       = false;
bool httpStarted  = false;
bool mdnsStarted  = false;

const uint8_t IDLE_LEVEL = 80;          // Idle gedimmt (von 255)
const uint8_t IDLE_R = 150, IDLE_G = 0, IDLE_B = 255;   // Violett: keine Kanal-, Countdown- oder GO-Farbe
const uint8_t PREVIEW_DEFAULT_R = 255, PREVIEW_DEFAULT_G = 180, PREVIEW_DEFAULT_B = 0;

// ---- Hilfsfunktionen -----------------------------------------------------
static const char *sceneName(uint8_t op) {
  switch (op) {
    case OP_IDLE:    return "idle";
    case OP_PREVIEW: return "preview";
    case OP_COUNT:   return "count";
    case OP_GO:      return "go";
    case OP_FINISH:  return "finish";
    default:         return "unknown";
  }
}

static void enqueueMsg(const Msg &m) {
  if (inbox) xQueueSend(inbox, &m, 0);
}

static void enqueueOp(uint8_t op) {
  Msg m = {};
  m.len = 1;
  m.b[0] = op;
  enqueueMsg(m);
}

static void enqueueOpArg(uint8_t op, uint8_t arg) {
  Msg m = {};
  m.len = 2;
  m.b[0] = op;
  m.b[1] = arg;
  enqueueMsg(m);
}

static void enqueuePreviewSolid(uint8_t r, uint8_t g, uint8_t b) {
  Msg m = {};
  m.len = 1 + 3 * PADS;
  m.b[0] = OP_PREVIEW;
  for (int p = 0; p < PADS; p++) {
    m.b[1 + 3 * p + 0] = r;
    m.b[1 + 3 * p + 1] = g;
    m.b[1 + 3 * p + 2] = b;
  }
  enqueueMsg(m);
}

static bool parseHexColor(const String &hexIn, uint8_t &r, uint8_t &g, uint8_t &b) {
  String s = hexIn;
  s.trim();
  if (s.startsWith("#")) s.remove(0, 1);
  if (s.length() != 6) return false;
  for (int i = 0; i < 6; i++) {
    if (!isxdigit((unsigned char)s[i])) return false;
  }
  unsigned long v = strtoul(s.c_str(), nullptr, 16);
  r = (v >> 16) & 0xFF;
  g = (v >> 8) & 0xFF;
  b = v & 0xFF;
  return true;
}

// Schlichte JSON-Helfer ohne externe Bibliothek (ArduinoJson nicht nötig).
static const char *findJsonKey(const char *json, const char *key) {
  if (!json || !key) return nullptr;
  char needle[40];
  snprintf(needle, sizeof(needle), "\"%s\"", key);
  const char *p = strstr(json, needle);
  if (!p) return nullptr;
  p += strlen(needle);
  while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
  if (*p != ':') return nullptr;
  p++;
  while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
  return p;
}

static bool jsonGetInt(const char *json, const char *key, int &out) {
  const char *p = findJsonKey(json, key);
  if (!p || (*p != '-' && !isdigit((unsigned char)*p))) return false;
  char *end = nullptr;
  long v = strtol(p, &end, 10);
  if (end == p) return false;
  out = (int)v;
  return true;
}

static bool jsonGetString(const char *json, const char *key, char *out, size_t outSize) {
  const char *p = findJsonKey(json, key);
  if (!p || *p != '"') return false;
  p++;
  size_t i = 0;
  while (*p && *p != '"') {
    if (*p == '\\' && *(p + 1)) p++;
    if (i + 1 < outSize) out[i++] = *p;
    p++;
  }
  if (*p != '"') return false;
  out[i] = '\0';
  return true;
}

static bool parseRgbTriple(const char *&p, uint8_t &r, uint8_t &g, uint8_t &b) {
  while (*p && *p != '[') p++;
  if (*p != '[') return false;
  p++;
  int vals[3];
  for (int i = 0; i < 3; i++) {
    while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    if (!isdigit((unsigned char)*p) && *p != '-') return false;
    char *end = nullptr;
    long v = strtol(p, &end, 10);
    if (end == p) return false;
    vals[i] = v < 0 ? 0 : (v > 255 ? 255 : (int)v);
    p = end;
    while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')) p++;
    if (i < 2) {
      if (*p != ',') return false;
      p++;
    }
  }
  if (*p != ']') return false;
  p++;
  r = (uint8_t)vals[0];
  g = (uint8_t)vals[1];
  b = (uint8_t)vals[2];
  return true;
}

static bool jsonGetColor(const char *json, const char *key, uint8_t &r, uint8_t &g, uint8_t &b) {
  const char *p = findJsonKey(json, key);
  if (!p) return false;
  if (*p == '[') return parseRgbTriple(p, r, g, b);
  if (*p == '"') {
    char hex[16];
    if (jsonGetString(json, key, hex, sizeof(hex))) {
      return parseHexColor(String(hex), r, g, b);
    }
  }
  return false;
}

static bool jsonGetPads(const char *json, uint8_t out[PADS][3]) {
  const char *p = findJsonKey(json, "pads");
  if (!p || *p != '[') return false;
  p++;
  memset(out, 0, PADS * 3);
  int count = 0;
  while (*p && count < PADS) {
    while (*p && (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n' || *p == ',')) p++;
    if (*p == ']') break;
    if (*p == '[') {
      if (!parseRgbTriple(p, out[count][0], out[count][1], out[count][2])) return false;
      count++;
    } else if (*p == '"') {
      p++;
      char hex[16];
      size_t i = 0;
      while (*p && *p != '"') {
        if (i + 1 < sizeof(hex)) hex[i++] = *p;
        p++;
      }
      if (*p != '"') return false;
      p++;
      hex[i] = '\0';
      if (!parseHexColor(String(hex), out[count][0], out[count][1], out[count][2])) return false;
      count++;
    } else {
      return false;
    }
  }
  return count > 0;
}

static void jsonEscape(const char *in, char *out, size_t outSize) {
  size_t j = 0;
  for (size_t i = 0; in && in[i] && j + 2 < outSize; i++) {
    char c = in[i];
    if (c == '"' || c == '\\') {
      if (j + 3 >= outSize) break;
      out[j++] = '\\';
      out[j++] = c;
    } else if ((unsigned char)c >= 0x20) {
      out[j++] = c;
    }
  }
  out[j] = '\0';
}

// ---- BLE-Callbacks -------------------------------------------------------
class CmdCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic *c, NimBLEConnInfo &info) override {
    NimBLEAttValue v = c->getValue();
    Msg m;
    m.len = v.length() > sizeof(m.b) ? sizeof(m.b) : v.length();
    memcpy(m.b, v.data(), m.len);
    xQueueSend(inbox, &m, 0);           // Queue voll: Befehl verwerfen, nie blockieren
  }
};

// Format beim Schreiben: "SSID\nPASSWORT" (oder leer zum Deaktivieren von WLAN).
class WifiCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic *c, NimBLEConnInfo &info) override {
    NimBLEAttValue v = c->getValue();
    WifiConfigReq req = {};
    const uint8_t *data = v.data();
    size_t len = v.length();
    size_t sep = len;
    for (size_t i = 0; i < len; i++) {
      if (data[i] == '\n' || data[i] == '\t' || data[i] == '\0') { sep = i; break; }
    }
    size_t ssidLen = sep > sizeof(req.ssid) - 1 ? sizeof(req.ssid) - 1 : sep;
    memcpy(req.ssid, data, ssidLen);
    req.ssid[ssidLen] = '\0';
    if (sep + 1 < len) {
      size_t passLen = len - (sep + 1);
      if (passLen > sizeof(req.pass) - 1) passLen = sizeof(req.pass) - 1;
      memcpy(req.pass, data + sep + 1, passLen);
      req.pass[passLen] = '\0';
    }
    // Eventuelle \r am Ende entfernen
    while (ssidLen > 0 && req.ssid[ssidLen - 1] == '\r') req.ssid[--ssidLen] = '\0';
    size_t pLen = strlen(req.pass);
    while (pLen > 0 && (req.pass[pLen - 1] == '\r' || req.pass[pLen - 1] == '\n')) req.pass[--pLen] = '\0';
    xQueueOverwrite(wifiInbox, &req);
  }
};

class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer *s, NimBLEConnInfo &info) override {
    justConnected = true;
  }
  void onDisconnect(NimBLEServer *s, NimBLEConnInfo &info, int reason) override {
    // Szene bleibt stehen (ein Rennen läuft weiter), Rampe ist sofort wieder auffindbar.
    bool ok = NimBLEDevice::startAdvertising();
  }
};

// ---- WLAN & HTTP-API -----------------------------------------------------
void publishWifiState() {
  if (!wifiChr) return;
  char escSsid[68];
  jsonEscape(wifiSsid, escSsid, sizeof(escSsid));
  char buf[192];
  if (!wifiEnabled) {
    snprintf(buf, sizeof(buf), "{\"state\":\"off\"}");
  } else if (wifiUp) {
    String ip = WiFi.localIP().toString();
    snprintf(buf, sizeof(buf),
             "{\"state\":\"connected\",\"ssid\":\"%s\",\"ip\":\"%s\",\"host\":\"%s.local\"}",
             escSsid, ip.c_str(), MDNS_HOST);
  } else {
    snprintf(buf, sizeof(buf), "{\"state\":\"connecting\",\"ssid\":\"%s\"}", escSsid);
  }
  wifiChr->setValue((const uint8_t *)buf, strlen(buf));
  wifiChr->notify();
}

static void sendCors() {
  httpServer.sendHeader("Access-Control-Allow-Origin", "*");
  httpServer.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  httpServer.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  httpServer.sendHeader("Access-Control-Allow-Private-Network", "true");
}

static void sendJson(int code, const char *body) {
  sendCors();
  httpServer.send(code, "application/json", body);
}

static void sendStateJson() {
  NimBLEServer *srv = NimBLEDevice::getServer();
  bool bleConn = srv && srv->getConnectedCount() > 0;
  String ip = wifiUp ? WiFi.localIP().toString() : "";
  char buf[280];
  snprintf(buf, sizeof(buf),
           "{\"protocol\":%d,\"fw\":\"%d.%d\",\"device\":\"%s\","
           "\"scene\":\"%s\",\"sceneCode\":%u,\"brightness\":%u,\"pads\":%d,"
           "\"bleConnected\":%s,\"ip\":\"%s\",\"host\":\"%s.local\"}",
           PROTO_VERSION, FW_MAJOR, FW_MINOR, DEVICE_NAME,
           sceneName(scene), scene, maxBright, PADS,
           bleConn ? "true" : "false", ip.c_str(), MDNS_HOST);
  sendJson(200, buf);
}

static void handleApiPreview() {
  String body = httpServer.arg("plain");
  uint8_t pads[PADS][3];
  uint8_t r, g, b;

  if (body.length() > 0 && jsonGetPads(body.c_str(), pads)) {
    Msg m = {};
    m.len = 1 + 3 * PADS;
    m.b[0] = OP_PREVIEW;
    for (int p = 0; p < PADS; p++) {
      m.b[1 + 3 * p + 0] = pads[p][0];
      m.b[1 + 3 * p + 1] = pads[p][1];
      m.b[1 + 3 * p + 2] = pads[p][2];
    }
    enqueueMsg(m);
  } else if (body.length() > 0 && jsonGetColor(body.c_str(), "color", r, g, b)) {
    enqueuePreviewSolid(r, g, b);
  } else if (httpServer.hasArg("color") && parseHexColor(httpServer.arg("color"), r, g, b)) {
    enqueuePreviewSolid(r, g, b);
  } else {
    enqueuePreviewSolid(PREVIEW_DEFAULT_R, PREVIEW_DEFAULT_G, PREVIEW_DEFAULT_B);
  }
  sendJson(200, "{\"ok\":true,\"scene\":\"preview\"}");
}

static void handleApiCount() {
  int n = 3;
  if (httpServer.hasArg("n")) {
    n = httpServer.arg("n").toInt();
  } else {
    String body = httpServer.arg("plain");
    if (body.length() > 0) jsonGetInt(body.c_str(), "n", n);
  }
  if (n < 1 || n > 3) {
    sendJson(400, "{\"ok\":false,\"error\":\"n must be 1..3\"}");
    return;
  }
  enqueueOpArg(OP_COUNT, (uint8_t)n);
  char buf[48];
  snprintf(buf, sizeof(buf), "{\"ok\":true,\"scene\":\"count\",\"n\":%d}", n);
  sendJson(200, buf);
}

static void handleApiBrightness() {
  int val = -1;
  if (httpServer.hasArg("value")) {
    val = httpServer.arg("value").toInt();
  } else if (httpServer.hasArg("brightness")) {
    val = httpServer.arg("brightness").toInt();
  } else {
    String body = httpServer.arg("plain");
    if (body.length() > 0) {
      if (!jsonGetInt(body.c_str(), "value", val)) {
        jsonGetInt(body.c_str(), "brightness", val);
      }
    }
  }
  if (val < 0 || val > 255) {
    sendJson(400, "{\"ok\":false,\"error\":\"value must be 0..255\"}");
    return;
  }
  enqueueOpArg(OP_BRIGHTNESS, (uint8_t)val);
  char buf[48];
  snprintf(buf, sizeof(buf), "{\"ok\":true,\"brightness\":%d}", val);
  sendJson(200, buf);
}

static void handleApiWifi() {
  String body = httpServer.arg("plain");
  WifiConfigReq req = {};
  if (httpServer.hasArg("ssid")) {
    strncpy(req.ssid, httpServer.arg("ssid").c_str(), sizeof(req.ssid) - 1);
    if (httpServer.hasArg("password")) {
      strncpy(req.pass, httpServer.arg("password").c_str(), sizeof(req.pass) - 1);
    }
  } else if (body.length() > 0 && jsonGetString(body.c_str(), "ssid", req.ssid, sizeof(req.ssid))) {
    jsonGetString(body.c_str(), "password", req.pass, sizeof(req.pass));
  } else {
    sendJson(400, "{\"ok\":false,\"error\":\"missing ssid\"}");
    return;
  }
  xQueueOverwrite(wifiInbox, &req);
  sendJson(202, "{\"ok\":true,\"message\":\"applying wifi config\"}");
}

// FPVGate-kompatibler JSON-Webhook (POST /webhook)
static void handleFpvgateWebhook() {
  String body = httpServer.arg("plain");
  const char *js = body.c_str();
  int bri = -1;
  if (jsonGetInt(js, "brightness", bri) && bri >= 0 && bri <= 255) {
    enqueueOpArg(OP_BRIGHTNESS, (uint8_t)bri);
  }
  char effect[24] = "";
  bool hasEffect = jsonGetString(js, "effect", effect, sizeof(effect));
  uint8_t r = 0, g = 0, b = 0;
  bool hasColor = jsonGetColor(js, "color", r, g, b);

  if (hasEffect) {
    for (char *p = effect; *p; p++) *p = (char)tolower((unsigned char)*p);
    if (strcmp(effect, "off") == 0 || strcmp(effect, "idle") == 0) {
      enqueueOp(OP_IDLE);
    } else if (strcmp(effect, "go") == 0 || strcmp(effect, "racestart") == 0) {
      enqueueOp(OP_GO);
    } else if (strcmp(effect, "finish") == 0 || strcmp(effect, "racestop") == 0) {
      enqueueOp(OP_FINISH);
    } else if (strcmp(effect, "count") == 0 || strcmp(effect, "flash") == 0) {
      enqueueOpArg(OP_COUNT, 3);
    } else if (hasColor) {
      enqueuePreviewSolid(r, g, b);
    } else if (strcmp(effect, "preview") == 0) {
      enqueuePreviewSolid(PREVIEW_DEFAULT_R, PREVIEW_DEFAULT_G, PREVIEW_DEFAULT_B);
    }
  } else if (hasColor) {
    enqueuePreviewSolid(r, g, b);
  }
  sendJson(200, "{\"success\":true,\"event\":\"webhook\"}");
}

static void setupHttpRoutes() {
  // REST-API v1 (für dedizierte Startrampen-Clients, z. B. FPVGate)
  httpServer.on("/api/v1/state",      HTTP_GET,  sendStateJson);
  httpServer.on("/status",            HTTP_GET,  sendStateJson);
  httpServer.on("/api/v1/idle",       HTTP_POST, []() { enqueueOp(OP_IDLE);   sendJson(200, "{\"ok\":true,\"scene\":\"idle\"}"); });
  httpServer.on("/api/v1/preview",    HTTP_POST, handleApiPreview);
  httpServer.on("/api/v1/count",      HTTP_POST, handleApiCount);
  httpServer.on("/api/v1/go",         HTTP_POST, []() { enqueueOp(OP_GO);     sendJson(200, "{\"ok\":true,\"scene\":\"go\"}"); });
  httpServer.on("/api/v1/finish",     HTTP_POST, []() { enqueueOp(OP_FINISH); sendJson(200, "{\"ok\":true,\"scene\":\"finish\"}"); });
  httpServer.on("/api/v1/brightness", HTTP_POST, handleApiBrightness);
  httpServer.on("/api/v1/wifi",       HTTP_POST, handleApiWifi);

  // FPVGate-Webhook-Kompatibilität (funktioniert direkt mit FPVGates WebhookManager)
  auto onRaceStart = []() { enqueueOp(OP_GO);        sendJson(200, "{\"success\":true,\"event\":\"RaceStart\"}"); };
  auto onRaceStop  = []() { enqueueOp(OP_FINISH);    sendJson(200, "{\"success\":true,\"event\":\"RaceStop\"}"); };
  auto onOff       = []() { enqueueOp(OP_IDLE);      sendJson(200, "{\"success\":true,\"event\":\"off\"}"); };
  auto onFlash     = []() { enqueueOpArg(OP_COUNT, 3); sendJson(200, "{\"success\":true,\"event\":\"flash\"}"); };
  auto onLap       = []() { sendJson(200, "{\"success\":true,\"event\":\"Lap\"}"); };
  auto onGhostLap  = []() { sendJson(200, "{\"success\":true,\"event\":\"GhostLap\"}"); };
  auto onRaceColor = []() {
    uint8_t r, g, b;
    if (httpServer.hasArg("color") && parseHexColor(httpServer.arg("color"), r, g, b)) {
      enqueuePreviewSolid(r, g, b);
    } else {
      enqueuePreviewSolid(PREVIEW_DEFAULT_R, PREVIEW_DEFAULT_G, PREVIEW_DEFAULT_B);
    }
    sendJson(200, "{\"success\":true,\"event\":\"RaceColor\"}");
  };

  httpServer.on("/RaceStart", HTTP_GET,  onRaceStart);
  httpServer.on("/RaceStart", HTTP_POST, onRaceStart);
  httpServer.on("/RaceStop",  HTTP_GET,  onRaceStop);
  httpServer.on("/RaceStop",  HTTP_POST, onRaceStop);
  httpServer.on("/off",       HTTP_GET,  onOff);
  httpServer.on("/off",       HTTP_POST, onOff);
  httpServer.on("/flash",     HTTP_GET,  onFlash);
  httpServer.on("/flash",     HTTP_POST, onFlash);
  httpServer.on("/Lap",       HTTP_GET,  onLap);
  httpServer.on("/Lap",       HTTP_POST, onLap);
  httpServer.on("/GhostLap",  HTTP_GET,  onGhostLap);
  httpServer.on("/GhostLap",  HTTP_POST, onGhostLap);
  httpServer.on("/RaceColor", HTTP_GET,  onRaceColor);
  httpServer.on("/RaceColor", HTTP_POST, onRaceColor);
  httpServer.on("/webhook",   HTTP_POST, handleFpvgateWebhook);

  httpServer.onNotFound([]() {
    if (httpServer.method() == HTTP_OPTIONS) {
      sendCors();
      httpServer.send(204);
      return;
    }
    sendJson(404, "{\"ok\":false,\"error\":\"not found\"}");
  });
}

static void startWifiIfConfigured() {
  if (mdnsStarted) { MDNS.end(); mdnsStarted = false; }
  if (httpStarted) { httpServer.stop(); httpStarted = false; }
  wifiUp = false;

  if (wifiSsid[0] == '\0') {
    if (wifiEnabled) {
      WiFi.disconnect(true);
      WiFi.mode(WIFI_OFF);
    }
    wifiEnabled = false;
    publishWifiState();
    return;
  }

  wifiEnabled = true;
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(MDNS_HOST);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(true);                  // wichtig für stabile BLE/WLAN-Koexistenz auf dem ESP32-C5
  WiFi.begin(wifiSsid, wifiPass);
  publishWifiState();
}

static void loadWifiConfig() {
  prefs.begin("rampe", true);
  bool hasSaved = prefs.isKey("ssid");
  if (hasSaved) {
    prefs.getString("ssid", wifiSsid, sizeof(wifiSsid));
    prefs.getString("pass", wifiPass, sizeof(wifiPass));
  } else {
    strncpy(wifiSsid, WIFI_SSID, sizeof(wifiSsid) - 1);
    wifiSsid[sizeof(wifiSsid) - 1] = '\0';
    strncpy(wifiPass, WIFI_PASS, sizeof(wifiPass) - 1);
    wifiPass[sizeof(wifiPass) - 1] = '\0';
  }
  prefs.end();
}

static void applyWifiConfig(const WifiConfigReq &req) {
  strncpy(wifiSsid, req.ssid, sizeof(wifiSsid) - 1);
  wifiSsid[sizeof(wifiSsid) - 1] = '\0';
  strncpy(wifiPass, req.pass, sizeof(wifiPass) - 1);
  wifiPass[sizeof(wifiPass) - 1] = '\0';

  prefs.begin("rampe", false);
  prefs.putString("ssid", wifiSsid);
  prefs.putString("pass", wifiPass);
  prefs.end();

  startWifiIfConfigured();
}

static void pollWifi() {
  WifiConfigReq req;
  if (xQueueReceive(wifiInbox, &req, 0) == pdTRUE) {
    applyWifiConfig(req);
  }
  if (!wifiEnabled) return;

  bool connected = (WiFi.status() == WL_CONNECTED);
  if (connected && !wifiUp) {
    wifiUp = true;
    if (!httpStarted) {
      httpServer.begin();
      httpStarted = true;
    }
    if (!mdnsStarted && MDNS.begin(MDNS_HOST)) {
      MDNS.addService("http", "tcp", HTTP_PORT);
      MDNS.addServiceTxt("http", "tcp", "type", "fpvgate-ramp");
      MDNS.addServiceTxt("http", "tcp", "proto", "1");
      mdnsStarted = true;
    }
    publishWifiState();
  } else if (!connected && wifiUp) {
    wifiUp = false;
    if (mdnsStarted) { MDNS.end(); mdnsStarted = false; }
    publishWifiState();
  }

  if (wifiUp && httpStarted) {
    httpServer.handleClient();
  }
}

// ---- Szenen --------------------------------------------------------------
void publishState() {
  if (!stateChr) return;
  uint8_t s[4] = { PROTO_VERSION, scene, FW_MAJOR, FW_MINOR };
  stateChr->setValue(s, sizeof(s));
  stateChr->notify();
}

void setScene(uint8_t op) {
  scene = op;
  sceneStart = millis();
  publishState();
}

void handle(const Msg &m) {
  if (m.len == 0) return;
  switch (m.b[0]) {
    case OP_IDLE:
      if (m.len == 1) setScene(OP_IDLE);
      break;
    case OP_PREVIEW:
      if (m.len == 1 + 3 * PADS) {
        for (int p = 0; p < PADS; p++)
          for (int k = 0; k < 3; k++) padColor[p][k] = m.b[1 + 3 * p + k];
        setScene(OP_PREVIEW);
      }
      break;
    case OP_COUNT:
      if (m.len == 2 && m.b[1] >= 1 && m.b[1] <= 3) setScene(OP_COUNT);   // jede Zahl startet den Puls neu
      break;
    case OP_GO:
      if (m.len == 1) setScene(OP_GO);
      break;
    case OP_FINISH:
      if (m.len == 1) setScene(OP_FINISH);
      break;
    case OP_BRIGHTNESS:
      if (m.len == 2) maxBright = m.b[1];
      break;
    default:
      break;                            // unbekannt: ignorieren
  }
}

// Farbe mit Pegel 0..255 und der globalen Obergrenze skalieren.
uint32_t col(uint8_t r, uint8_t g, uint8_t b, uint8_t level) {
  uint32_t s = (uint32_t)level * maxBright / 255;
  return strip.Color(r * s / 255, g * s / 255, b * s / 255);
}

void fillAll(uint8_t r, uint8_t g, uint8_t b, uint8_t level) {
  strip.fill(col(r, g, b, level));
}

void fillPad(int p, uint8_t r, uint8_t g, uint8_t b, uint8_t level) {
  strip.fill(col(r, g, b, level), p * LEDS_PER_PAD, LEDS_PER_PAD);
}

void render() {
  uint32_t t = millis() - sceneStart;
  switch (scene) {
    case OP_IDLE:
      fillAll(IDLE_R, IDLE_G, IDLE_B, IDLE_LEVEL);
      break;
    case OP_PREVIEW:
      for (int p = 0; p < PADS; p++) fillPad(p, padColor[p][0], padColor[p][1], padColor[p][2], 160);
      break;
    case OP_COUNT: {
      // sofort voll, dann in 800 ms linear auf 20 %
      uint8_t level = t >= 800 ? 51 : 255 - (uint32_t)(255 - 51) * t / 800;
      fillAll(255, 0, 0, level);
      break;
    }
    case OP_GO:
      fillAll(0, 255, 0, t < 3000 ? 255 : 90);
      break;
    case OP_FINISH:
      if (t >= 5000) { setScene(OP_IDLE); fillAll(IDLE_R, IDLE_G, IDLE_B, IDLE_LEVEL); }
      else fillAll(255, 255, 255, (t / 200) % 2 == 0 ? 255 : 0);
      break;
  }
  // Diagnose-Anzeige: erste 5 s nach dem Einschalten der LEDs
  if (diagUntil == 0) diagUntil = millis() + 5000;
  if (millis() < diagUntil) {
    if (resetReason == ESP_RST_BROWNOUT) fillPad(0, 255, 0, 0, 120);
    else if (resetReason == ESP_RST_PANIC || resetReason == ESP_RST_INT_WDT ||
             resetReason == ESP_RST_TASK_WDT || resetReason == ESP_RST_WDT) fillPad(0, 255, 200, 0, 120);
  }
  // kurzer blauer Blitz, wenn sich der Timer verbunden hat
  if (millis() < connectFlashUntil) fillAll(0, 80, 255, 200);
  // show() sperrt je nach Treiber Interrupts (ca. 2 ms bei 64 LEDs): nur senden, wenn sich das Bild ändert,
  // damit BLE-Ereignisse nicht dauernd gestört werden.
  static uint32_t lastHash = 0;
  uint32_t h = 2166136261u;
  const uint8_t *px = strip.getPixels();
  for (int i = 0; i < NUM_LEDS * 3; i++) h = (h ^ px[i]) * 16777619u;
  if (h != lastHash) { lastHash = h; strip.show(); }
}

// ---- Setup und Loop ------------------------------------------------------
void setup() {
  resetReason = esp_reset_reason();
  inbox = xQueueCreate(16, sizeof(Msg));
  wifiInbox = xQueueCreate(1, sizeof(WifiConfigReq));

  strip.begin();
  strip.clear();
  strip.show();

  NimBLEDevice::init(DEVICE_NAME);
  NimBLEDevice::setMTU(128);
  NimBLEServer *server = NimBLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  NimBLEService *svc = server->createService(SERVICE_UUID);
  NimBLECharacteristic *cmd = svc->createCharacteristic(CMD_UUID, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
  cmd->setCallbacks(new CmdCallbacks());
  stateChr = svc->createCharacteristic(STATE_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  wifiChr = svc->createCharacteristic(WIFI_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::NOTIFY);
  wifiChr->setCallbacks(new WifiCallbacks());

  // Service-UUID ins Advertising (Filter im Chrome-Dialog), Name in die Scan Response.
  NimBLEAdvertisementData advData;
  advData.setFlags(BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP);
  advData.addServiceUUID(NimBLEUUID(SERVICE_UUID));
  NimBLEAdvertisementData scanData;
  scanData.setName(DEVICE_NAME);
  NimBLEAdvertising *adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);
  adv->setAdvertisementData(advData);
  adv->setScanResponseData(scanData);
  bool advOk = adv->start();

  setupHttpRoutes();
  loadWifiConfig();
  startWifiIfConfigured();

  setScene(OP_IDLE);
}

void loop() {
  static uint32_t lastCheck = 0;
  if (millis() - lastCheck >= 5000) {   // Wächter: nur neu starten, wenn Advertising wirklich aus ist
    lastCheck = millis();
    NimBLEServer *srv = NimBLEDevice::getServer();
    if (srv && srv->getConnectedCount() == 0 && !NimBLEDevice::getAdvertising()->isAdvertising()) {
      bool ok = NimBLEDevice::startAdvertising();
    }
  }

  pollWifi();

  Msg m;
  while (xQueueReceive(inbox, &m, 0) == pdTRUE) handle(m);
  if (justConnected) { justConnected = false; connectFlashUntil = millis() + 300; }

  static uint32_t lastFrame = 0;
  if (millis() - lastFrame >= 33 && millis() > 2000) {  // ca. 30 Bilder/s, LEDs erst 2 s nach BLE-Start
    lastFrame = millis();
    render();
  }
}
