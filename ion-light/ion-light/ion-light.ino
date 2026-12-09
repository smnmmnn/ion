#include <FastLED.h>

#define LED_PIN 27
#define NUM_LEDS 25
#define QUIET_MS 12000

CRGB leds[NUM_LEDS];
CRGB colors[NUM_LEDS];
char effects[NUM_LEDS];
char line[256];
int length = 0;
unsigned long heardAt = 0;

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

void take(const char* text, int size) {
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

uint8_t level(char effect, unsigned long now) {
  if (effect == 'b') return 40 + scale8(sin8((now / 10) % 256), 215);
  if (effect == 'f') return (now % 1000) < 600 ? 255 : 0;
  return 255;
}

void setup() {
  Serial.begin(115200);
  FastLED.addLeds<WS2812, LED_PIN, GRB>(leds, NUM_LEDS);
  FastLED.setBrightness(20);
  for (int i = 0; i < NUM_LEDS; i++) colors[i] = CRGB::Black;
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') {
      take(line, length);
      length = 0;
    } else if (length < (int)sizeof(line) - 1) {
      line[length++] = c;
    }
  }

  unsigned long now = millis();
  bool quiet = heardAt == 0 || now - heardAt > QUIET_MS;
  for (int i = 0; i < NUM_LEDS; i++) {
    leds[i] = quiet ? CRGB::Black : colors[i];
    if (!quiet) leds[i].nscale8_video(level(effects[i], now));
  }
  if (quiet) leds[12] = (now % 2000) < 150 ? CRGB(120, 0, 0) : CRGB::Black;
  FastLED.show();
  delay(20);
}
