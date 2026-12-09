# ion-light

A glance at what Ion is doing, on an M5Stack Atom Matrix (a 5x5 LED cube), plugged into the Mac by USB-C or on any USB charger on the same Wi-Fi.

ion-core decides every pixel; the Atom only draws what it is sent. Each live thread gets a 2x2 corner, a fifth to eighth thread one dot on the middle cross.

| Light | Means |
|---|---|
| orange, blinking | a thread needs you |
| red | a thread failed and you haven't heard it yet |
| green | a thread finished and you haven't heard it yet |
| blue, breathing | Ion's thread is working |
| purple, breathing | another agent's thread is working |
| dim blue | ready for an agent to claim |
| white breathing centre | a conversation is open |
| dim green centre | nothing is going on |
| red blip in the centre | ion-core has gone quiet |
| blue blip in the centre | not on Wi-Fi yet, and nothing over USB |
| amber breathing centre | waiting to be told which Wi-Fi to join |

The voice also has a `light` tool to put a small picture on it for a few seconds, its own choice when.

## Set up

```bash
brew install arduino-cli
arduino-cli config add board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli core update-index && arduino-cli core install esp32:esp32 && arduino-cli lib install FastLED
ls /dev/cu.usbserial-*
arduino-cli compile --fqbn esp32:esp32:m5stack_atom ion-light/ion-light
arduino-cli upload --fqbn esp32:esp32:m5stack_atom:UploadSpeed=115200 -p /dev/cu.usbserial-XXXXXXXX ion-light/ion-light
```

To check the Atom without restarting Ion, run `cd ion-core && npm run light:demo -- /dev/cu.usbserial-XXXXXXXX`. It walks through every state, saying in the terminal what the Atom should show.

Then set `ION_LIGHT=/dev/cu.usbserial-XXXXXXXX` in `ion-core/.env` and restart Ion. Faster upload speeds fail on some units.

## Away from the Mac

The first time it starts it has no Wi-Fi and offers its own network, `Ion Light setup`, with the centre breathing amber. Join it from a phone, and the page that opens asks which Wi-Fi to join and its password. It needs a 2.4 GHz network the Mac can reach. Holding the button five seconds forgets the Wi-Fi and offers the setup network again. Over USB, a line `W<network>` tab `<password>` does the same.

Once on Wi-Fi it answers as `ion-light.local`, port 7700. Set `ION_LIGHT=ion-light.local` (or an address, `192.168.1.40:7700`) and restart Ion. ion-core connects and sends the same lines as over USB, trying again every five seconds when the light is unplugged or the Wi-Fi drops. USB keeps working either way.

## The line it reads

`P` and 25 pixels, row by row from the top left, each `RRGGBB` and an effect letter (`s` steady, `b` breathe, `f` flash), then a newline, at 115200 baud over USB or on a TCP connection to port 7700. ion-core sends it on every change and every three seconds; after twelve quiet seconds the Atom shows the red blip.
