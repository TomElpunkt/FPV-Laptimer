// RaceTimer-Rampe – LED-Steuerung der Startrampe auf einem Seeed XIAO ESP32-C5.
//
// Der RaceTimer im Browser verbindet sich per Web Bluetooth und schreibt kurze
// Befehle (Protokoll v1, siehe ramp/README.md im Repo):
//   01                     IDLE        gedimmtes Violett
//   02 (r g b) x 4         PREVIEW     Pad 1 bis 4 in den übergebenen Farben, Schwarz = aus
//   03 n                   COUNT       roter Puls (n = 3, 2, 1)
//   04                     GO          Grün, 3 s voll, dann gedimmt
//   05                     FINISH      Weiß blinkt 5 s im 200-ms-Takt, danach IDLE
//   06 max                 BRIGHTNESS  Obergrenze 0..255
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
// Board:    ESP32C5 Dev Module.
// Die beiliegende 2,4-GHz-Antenne des XIAO muss angesteckt sein, sonst bricht Bluetooth ab.
// Die Finish-Dauer (5000 ms in OP_FINISH) muss zu FINISH_MS in web/timer/ramp.js passen.

#include <NimBLEDevice.h>
#include <Adafruit_NeoPixel.h>

// ---- Hardware: an den Aufbau anpassen -----------------------------------
// GPIO5 ist laut ESP32-C5-Datenblatt kein Strapping- und kein USB-Pin. Er ist zwar
// JTAG (MTDO), das stört aber nur bei einem externen JTAG-Adapter.
#define LED_PIN       5
#define PADS          4
#define LEDS_PER_PAD  16      // 2 WS2812B-8-Sticks je Pad
#define NUM_LEDS      (PADS * LEDS_PER_PAD)

// ---- Protokoll -----------------------------------------------------------
#define PROTO_VERSION 1
#define FW_MAJOR      1
#define FW_MINOR      0
static const char *DEVICE_NAME  = "RaceTimer-Rampe";
static const char *SERVICE_UUID = "65976425-fdb7-4b39-b9c0-42daa0923faf";
static const char *CMD_UUID     = "bb6aef24-0945-4273-97b1-bd889c5e7591";
static const char *STATE_UUID   = "535a5ff0-5993-4383-88cd-ed3633dd71c7";

enum Op : uint8_t {
  OP_IDLE = 0x01, OP_PREVIEW = 0x02, OP_COUNT = 0x03, OP_GO = 0x04,
  OP_FINISH = 0x05, OP_BRIGHTNESS = 0x06
};

// ---- Zustand -------------------------------------------------------------
Adafruit_NeoPixel strip(NUM_LEDS, LED_PIN, NEO_GRB + NEO_KHZ800);
NimBLECharacteristic *stateChr = nullptr;

struct Msg { uint8_t len; uint8_t b[20]; };
QueueHandle_t inbox;                    // BLE-Task -> loop(), damit die LEDs nur in loop() angefasst werden

uint8_t  scene      = OP_IDLE;
uint32_t sceneStart = 0;                // millis() beim Szenenwechsel
uint8_t  padColor[PADS][3] = {};        // PREVIEW-Farben
uint8_t  maxBright  = 80;              // Obergrenze, schont Netzteil und Augen
volatile bool justConnected = false;
uint32_t connectFlashUntil = 0;
esp_reset_reason_t resetReason = ESP_RST_UNKNOWN;
uint32_t diagUntil = 0;                 // Diagnose: Pad 1 nach Brownout rot, nach Absturz/Watchdog gelb

const uint8_t IDLE_LEVEL = 80;          // Idle gedimmt (von 255)
const uint8_t IDLE_R = 150, IDLE_G = 0, IDLE_B = 255;   // Violett: keine Kanal-, Countdown- oder GO-Farbe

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

class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer *s, NimBLEConnInfo &info) override {
    justConnected = true;
  }
  void onDisconnect(NimBLEServer *s, NimBLEConnInfo &info, int reason) override {
    // Szene bleibt stehen (ein Rennen läuft weiter), Rampe ist sofort wieder auffindbar.
    bool ok = NimBLEDevice::startAdvertising();
  }
};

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

  strip.begin();
  strip.clear();
  strip.show();

  NimBLEDevice::init(DEVICE_NAME);
  NimBLEServer *server = NimBLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  NimBLEService *svc = server->createService(SERVICE_UUID);
  NimBLECharacteristic *cmd = svc->createCharacteristic(CMD_UUID, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
  cmd->setCallbacks(new CmdCallbacks());
  stateChr = svc->createCharacteristic(STATE_UUID, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);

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

  Msg m;
  while (xQueueReceive(inbox, &m, 0) == pdTRUE) handle(m);
  if (justConnected) { justConnected = false; connectFlashUntil = millis() + 300; }

  static uint32_t lastFrame = 0;
  if (millis() - lastFrame >= 33 && millis() > 2000) {  // ca. 30 Bilder/s, LEDs erst 2 s nach BLE-Start
    lastFrame = millis();
    render();
  }
}
