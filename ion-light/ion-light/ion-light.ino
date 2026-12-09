#include <DNSServer.h>
#include <ESPmDNS.h>
#include <FastLED.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>

#define LED_PIN 27
#define BUTTON_PIN 39
#define NUM_LEDS 25
#define QUIET_MS 12000
#define PORT 7700
#define NAME "ion-light"
#define SETUP_NETWORK "Ion Light setup"
#define JOIN_MS 20000

CRGB leds[NUM_LEDS];
CRGB colors[NUM_LEDS];
char effects[NUM_LEDS];
unsigned long heardAt = 0;

struct Reader {
  char line[256];
  int length = 0;
};
Reader fromSerial, fromWifi;

Preferences saved;
WiFiServer server(PORT);
WiFiClient client;
WebServer page(80);
DNSServer dns;
bool settingUp = false;
bool listening = false;
unsigned long joinedAt = 0;
unsigned long buttonAt = 0;

int hex(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

int byteAt(const char* p) {
  int high = hex(p[0]), low = hex(p[1]);
  return high < 0 || low < 0 ? -1 : high * 16 + low;
}

void join(const String& network, const String& password) {
  WiFi.disconnect();
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(NAME);
  WiFi.setSleep(false);
  WiFi.begin(network.c_str(), password.c_str());
  joinedAt = millis();
}

void remember(const String& network, const String& password) {
  saved.putString("network", network);
  saved.putString("password", password);
  Serial.printf("Saved Wi-Fi \"%s\", joining.\n", network.c_str());
}

void take(const char* text, int size) {
  if (size > 1 && text[0] == 'W') {
    String rest = String(text + 1).substring(0, size - 1);
    int tab = rest.indexOf('\t');
    String network = tab < 0 ? rest : rest.substring(0, tab);
    String password = tab < 0 ? "" : rest.substring(tab + 1);
    remember(network, password);
    settingUp = false;
    join(network, password);
    return;
  }
  if (size != 1 + NUM_LEDS * 7 || text[0] != 'P') return;
  for (int i = 0; i < NUM_LEDS; i++) {
    const char* p = text + 1 + i * 7;
    int r = byteAt(p), g = byteAt(p + 2), b = byteAt(p + 4);
    if (r < 0 || g < 0 || b < 0) return;
  }
  for (int i = 0; i < NUM_LEDS; i++) {
    const char* p = text + 1 + i * 7;
    colors[i] = CRGB(byteAt(p), byteAt(p + 2), byteAt(p + 4));
    effects[i] = p[6];
  }
  heardAt = millis();
}

void feed(Reader& reader, char c) {
  if (c == '\r') return;
  if (c == '\n') {
    reader.line[reader.length] = 0;
    take(reader.line, reader.length);
    reader.length = 0;
  } else if (reader.length < (int)sizeof(reader.line) - 1) {
    reader.line[reader.length++] = c;
  }
}

const char* FORM =
    "<!doctype html><meta name=viewport content='width=device-width'><title>Ion Light</title>"
    "<body style='font:18px system-ui;max-width:24em;margin:2em auto;padding:0 1em'>"
    "<h2>Ion Light</h2><p>Which Wi-Fi should it join? It needs the same network as the Mac, on 2.4 GHz.</p>"
    "<form method=post action=/join><p><input name=n placeholder='Network name' style='width:100%;font-size:18px'>"
    "<p><input name=p type=password placeholder='Password' style='width:100%;font-size:18px'>"
    "<p><button style='font-size:18px'>Join</button></form>";

void serve() {
  page.on("/join", HTTP_POST, []() {
    String network = page.arg("n"), password = page.arg("p");
    if (network.isEmpty()) return page.send(400, "text/html", FORM);
    page.send(200, "text/html", "<body style='font:18px system-ui;margin:2em'>Joining " + network + ". You can close this page.");
    delay(500);
    remember(network, password);
    dns.stop();
    WiFi.softAPdisconnect(true);
    settingUp = false;
    join(network, password);
  });
  page.onNotFound([]() { page.send(200, "text/html", FORM); });
  page.begin();
}

void setUp() {
  settingUp = true;
  WiFi.disconnect();
  WiFi.mode(WIFI_AP);
  WiFi.softAP(SETUP_NETWORK);
  dns.start(53, "*", WiFi.softAPIP());
  Serial.println("No Wi-Fi: join \"" SETUP_NETWORK "\" from a phone to choose one.");
}

void wifi(unsigned long now) {
  if (settingUp) {
    dns.processNextRequest();
    page.handleClient();
    return;
  }
  bool online = WiFi.status() == WL_CONNECTED;
  if (online && !listening) {
    server.begin();
    server.setNoDelay(true);
    MDNS.begin(NAME);
    MDNS.addService("ion-light", "tcp", PORT);
    listening = true;
    Serial.printf("On Wi-Fi as %s.local (%s), port %d.\n", NAME, WiFi.localIP().toString().c_str(), PORT);
  }
  if (!online && listening) {
    MDNS.end();
    server.end();
    listening = false;
    joinedAt = now;
  }
  if (!online && joinedAt && now - joinedAt > JOIN_MS) {
    WiFi.disconnect();
    int found = WiFi.scanNetworks();
    Serial.printf("Could not join \"%s\". It can see:", saved.getString("network").c_str());
    for (int i = 0; i < found; i++) Serial.printf(" \"%s\"", WiFi.SSID(i).c_str());
    Serial.println();
    WiFi.scanDelete();
    WiFi.begin(saved.getString("network").c_str(), saved.getString("password").c_str());
    joinedAt = now;
  }
  if (!listening) return;
  WiFiClient fresh = server.accept();
  if (fresh) {
    client.stop();
    client = fresh;
    fromWifi.length = 0;
  }
  while (client && client.connected() && client.available()) feed(fromWifi, client.read());
}

uint8_t level(char effect, unsigned long now) {
  if (effect == 'b') return 40 + scale8(sin8((now / 10) % 256), 215);
  if (effect == 'f') return (now % 1000) < 600 ? 255 : 0;
  return 255;
}

void setup() {
  Serial.begin(115200);
  pinMode(BUTTON_PIN, INPUT);
  FastLED.addLeds<WS2812, LED_PIN, GRB>(leds, NUM_LEDS);
  FastLED.setBrightness(20);
  for (int i = 0; i < NUM_LEDS; i++) colors[i] = CRGB::Black;
  WiFi.mode(WIFI_STA);
  saved.begin("ion-light");
  serve();
  String network = saved.getString("network");
  if (network.isEmpty()) setUp();
  else join(network, saved.getString("password"));
}

void loop() {
  unsigned long now = millis();
  while (Serial.available()) feed(fromSerial, Serial.read());
  wifi(now);

  if (digitalRead(BUTTON_PIN) == LOW) {
    if (!buttonAt) buttonAt = now;
    if (now - buttonAt > 5000 && !settingUp) {
      saved.clear();
      Serial.println("Forgot the Wi-Fi.");
      setUp();
    }
  } else {
    buttonAt = 0;
  }

  bool quiet = heardAt == 0 || now - heardAt > QUIET_MS;
  for (int i = 0; i < NUM_LEDS; i++) {
    leds[i] = quiet ? CRGB::Black : colors[i];
    if (!quiet) leds[i].nscale8_video(level(effects[i], now));
  }
  if (quiet && settingUp) {
    leds[12] = CRGB(255, 160, 0);
    leds[12].nscale8_video(level('b', now));
  } else if (quiet && !listening) {
    leds[12] = (now % 2000) < 150 ? CRGB(0, 0, 160) : CRGB::Black;
  } else if (quiet) {
    leds[12] = (now % 2000) < 150 ? CRGB(120, 0, 0) : CRGB::Black;
  }
  FastLED.show();
  delay(20);
}
