---
title: Making a Device You Bought Truly Yours: Reverse Engineering the Tuya USB PC Power Switch and Replacing Its Firmware with ESPHome
date: 2026-12-24
translationKey: tuya-usb-pc-power-switch-esphome
description: How I got rid of the Tuya cloud in a PC power control device — firmware analysis in Ghidra, UART sniffing, an ESP32-C3 hardware test bench, and a custom ESPHome external component.
tags: iot, esphome, home-assistant, tuya, reverse-engineering
---

## Background

I had two devices for controlling the power of my computers remotely. Both worked through the Tuya cloud API and were integrated into Home Assistant. Every so often I had to re-authorize the integration, and there were delays between sending a command and seeing it executed.

But what bothered me most was the principle: a device bought with my own money, installed in my computer and connected to my network, still depended on a third-party cloud. The possibility of outside infrastructure reaching it wasn't reassuring either.

So I decided to make the device I had bought truly mine. Just like in the good old days, when running your own hardware required neither the manufacturer's permission nor the availability of its servers.

The goal: replace the cloud control firmware with ESPHome, provide local integration with Home Assistant, and preserve as much of the factory functionality as possible.

## 1. Hardware

![Overall view of the board](/posts/tuya-usb-pc-power-switch-esphome/IMG_6550.jpeg)

The Tuya USB PC Power Switch V3 connects between the case power button and the motherboard. It can emulate a Power SW press and detect the computer's state from the Power LED. The version I examined also has a separate RF module.

Inside are two microcontrollers: a BK7231N, part of the CBU-IPEX wireless module, and an STC8H1K08, which handles the hardware logic. The board has a pairing/reset button, a connector for an external Wi-Fi antenna, and a spring antenna for RF.

![CBU-IPEX](/posts/tuya-usb-pc-power-switch-esphome/IMG_6549.jpeg)

![STC8H1K08 and the pairing button](/posts/tuya-usb-pc-power-switch-esphome/IMG_6548.jpeg)

| STC parameter | Value |
|---|---|
| Model | STC8H1K08 |
| Architecture | 8051 |
| Code Flash | 8 KB |
| EEPROM Flash | 4 KB |
| Frequency reported by diagnostics | 11.054 MHz |
| Bootloader | 7.3.13U |
| Magic ID | F734 |
| Manufacturing date | 26 September 2024 |

This information came from the STC bootloader. Reading out its original firmware remained a separate task. The L020 marking on the four-pin component does not by itself prove its exact model or purpose.

ESPHome supports BK72xx through LibreTiny. That meant there was no need to swap the Wi-Fi module for an ESP32: it was enough to keep the STC with its factory firmware and implement communication with it on the BK7231N.

![Architecture with the factory firmware](/posts/tuya-usb-pc-power-switch-esphome/en/factory-architecture.svg)

![Functional diagram of the device](/posts/tuya-usb-pc-power-switch-esphome/en/device.svg)

## 2. Factory firmware and diagnostic logs

I used UART, tio, and Ghidra for the investigation. The boot messages contained the string `V:BK7231N_1.0.1`. The device runs TuyaOS 3.8.18 with application version 1.0.0, and the link to the MCU runs at 9600 baud. The diagnostic logs also contained sensitive data, including the Wi-Fi password; logs like these must be sanitized before publishing.

It is important to distinguish the BK7231N debug UART from the binary UART between the BK and the STC. The first lets you study the application's boot process, the second the actual commands that control the device.

For static analysis I used the decrypted image `Tuya_CBU-IPEX_app_decrypted.bin`, loaded into Ghidra as ARM/Thumb with the base address `0x10000`. I do not describe the procedure for dumping and decrypting the firmware here: this article is not a reproducible guide to that step.

## 3. Reverse engineering in Ghidra

The task was not to reconstruct all of TuyaOS, but to find the functions responsible for communicating with the MCU. To keep the analysis systematic, I used the scripts `AuditMcuTx.java`, `AuditMcuRx.java`, and `AuditRfStudy.java`.

| Address | Purpose |
|---|---|
| `0x7134C` | Queueing a UART command |
| `0x74778` | Building a frame |
| `0x74758` | Checksum |
| `0x70F38` | Receiving a frame |
| `0x70EBC` | Dispatching |
| `0x739F8` | Writing a DP |
| `0x739BC` | Requesting DP state |
| `0x734C4` | Processing incoming DPs |
| `0x74564` | RF learning |

On the TX side, 65 direct calls to the sender and 36 command codes were confirmed. The RX dispatcher contains 45 entries and 35 unique codes. This is the coverage of the identified code paths, not a guarantee that this particular STC supports every operation. The SDK also includes MCU updates, time transfer, BLE, RF, and service operations.

## 4. UART protocol format

```text
55 AA | VER | CMD | LEN_H LEN_L | PAYLOAD | SUM8
```

The payload length is big-endian. SUM8 is the sum of all preceding bytes modulo 256. In the captured frames, the BK uses version 00 and the STC uses 03.

```text
TX: 55 AA 00 00 00 00 FF
RX: 55 AA 03 00 00 01 01 04
```

| CMD | Purpose |
|---|---|
| 00 | Heartbeat |
| 01 | Product information |
| 02 | Working mode |
| 03 | Network status |
| 06 | DP write |
| 07 | DP report |
| 08 | State request |
| 33 | RF operations |

A Data Point is encoded as `ID TYPE LEN_H LEN_L DATA`. The types are: 00 Raw, 01 Boolean, 02 Value, 03 String, 04 Enum, 05 Bitmap. Note that Enum is 04, not 05.

![UART frame structure](/posts/tuya-usb-pc-power-switch-esphome/en/uart-frame.svg)

## 5. Two-way UART capture of the factory firmware

Static analysis made it possible to reconstruct the format, but not the specific function map of the device. So I recorded the real traffic between the chips in both directions while the device was running its factory firmware.

![UART sniffing setup](/posts/tuya-usb-pc-power-switch-esphome/en/uart-sniffing.svg)

Original logs: [BK → MCU](/posts/tuya-usb-pc-power-switch-esphome/uart-bk-to-mcu.txt), [MCU → BK](/posts/tuya-usb-pc-power-switch-esphome/uart-mcu-to-bk.txt).

In 53.318 seconds, 44 frames were recorded: 21 from the BK (203 bytes) and 23 from the MCU (283 bytes). All 44 frames passed the header, length, and checksum checks.

| CMD | BK → MCU | MCU → BK |
|---|---:|---:|
| 00 | 6 | 5 |
| 01 | 1 | 1 |
| 02 | 1 | 1 |
| 03 | 1 | 1 |
| 06 | 11 | 0 |
| 07 | 0 | 15 |
| 08 | 1 | 0 |

![Distribution of UART commands](/posts/tuya-usb-pc-power-switch-esphome/en/uart-counts.svg)

The product information request returned this JSON:

```json
{"p":"0wwwgfhmcjepvs10","v":"1.0.0","m":0}
```

At startup, the sequence 00, 01, 02, 03, 08 was observed. The timestamps of the two channels are inverted in places, so they cannot be used to calculate the exact response latency.

One fragment, from 20 December 2026, turned out to be especially important:

```text
02:35:52.835 BK  → MCU  55 AA 00 03 00 01 04 07
02:35:52.891 MCU → BK   55 AA 03 03 00 00 05
02:35:52.891 MCU → BK   55 AA 03 07 00 05 01 01 00 01 00 11
02:35:52.891 MCU → BK   55 AA 03 07 00 05 28 01 00 01 00 38
02:35:52.891 MCU → BK   55 AA 03 07 00 05 26 04 00 01 01 3A
02:35:52.891 MCU → BK   55 AA 03 07 00 05 66 04 00 01 01 7A
02:35:52.891 MCU → BK   55 AA 03 07 00 05 65 04 00 01 02 7A
02:35:52.892 MCU → BK   55 AA 03 07 00 05 07 01 00 01 00 17
02:35:53.027 BK  → MCU  55 AA 00 08 00 00 07
```

All six reports in this capture appeared before request 08. This was the key to initial synchronization without the cloud.

![Initial synchronization sequence](/posts/tuya-usb-pc-power-switch-esphome/en/startup-sequence.svg)

## 6. A virtual motherboard on an ESP32-C3

Testing unknown commands on a working computer is unsafe. So I built a hardware test bench that emulates a motherboard and measures how the Tuya device reacts. The final bench logic does not need physical buttons or LEDs.

![Assembling the bench](/posts/tuya-usb-pc-power-switch-esphome/IMG_6625.jpeg)

![Wiring the bench](/posts/tuya-usb-pc-power-switch-esphome/IMG_6626.jpeg)

![The bench in operation](/posts/tuya-usb-pc-power-switch-esphome/IMG_6628.jpeg)

![Another angle](/posts/tuya-usb-pc-power-switch-esphome/IMG_6629.jpeg)

![Breadboard connections](/posts/tuya-usb-pc-power-switch-esphome/IMG_6634.jpeg)

| GPIO | Logical function |
|---|---|
| GPIO4 | Case button emulation |
| GPIO5 | PC power state emulation |
| GPIO6 | Power SW monitoring |
| GPIO7 | Power LED monitoring |

![Logical diagram of the bench, without level-matching circuits](/posts/tuya-usb-pc-power-switch-esphome/en/bench.svg)

The Tuya connector carries the Chinese labels `插按键` (button) and `插主板` (motherboard). My provisional numbering, from the solder side: 1–2 are the button input, 3–4 the Power SW output, 5–6 and 7–8 the Power LED pairs. No separate Reset SW was found.

About 3 V was measured at the button input. With power removed, the resistance was 6 MΩ between 1–2 and 33 MΩ between 3–4. This does not prove galvanic isolation. The LED negative must not automatically be treated as GND. The bench diagram is not a universal guide to connecting GPIOs directly; signal levels and matching circuits must be checked.

![Provisional pinout](/posts/tuya-usb-pc-power-switch-esphome/en/pinout.svg)

## 7. Automating the experiments

For the bench I created a diagnostic ESPHome configuration with the API methods `press_button(delay_seconds)`, `set_power_led(enabled)`, `uart_send(command,payload)`, and `uart_history()`. Logging GPIO transitions, pulse durations, and UART counters made it possible to match commands to physical reactions.

Data was collected with Python and aioesphomeapi:

```bash
uv run --no-project --with aioesphomeapi \
  python ESP/capture-tuya-stand.py --seconds 30 \
  | tee ESP/tuya-stand-capture.jsonl
```

Each test started from a known state, then a command was sent and the UART and GPIO activity was recorded. The result was a hardware-in-the-loop bench. Successfully sending a packet was not treated as proof that the operation had been carried out.

## 8. Why the initial DP map turned out to be wrong

The initial map, based on data from the Tuya platform, contained DP 1 `switch_1`, 2 `switch_usb1`, 3 `relay_status`, and 4 `child_lock`. However, writing DP 4 did not lock the button as expected. Analysis in Ghidra showed that the identifiers come from a runtime schema rather than being hardcoded in the generic serializer. The cloud method `tuya.device.schema.newest.get` also appears in the firmware.

![DP processing in the factory firmware](/posts/tuya-usb-pc-power-switch-esphome/en/dp-processing.svg)

Capturing the factory UART traffic made it possible to reconstruct the actual map:

| DP | HEX | Type | TX values | TX write count |
|---:|---|---|---|---:|
| 1 | 01 | Boolean | 1 | 3 |
| 38 | 26 | Enum | 0, 1 | 2 |
| 40 | 28 | Boolean | 0, 1 | 2 |
| 101 | 65 | Enum | 0, 1 | 2 |
| 102 | 66 | Enum | 0, 1 | 2 |
| 7 | 07 | Boolean | Not observed | 0 |

This confirms the identifiers and types, but the physical purpose of each DP has to be verified separately.

## 9. Unexpected behavior of the state request

In separate bench tests, the command `55 AA 00 08 00 00 07` produced no observable response, although the heartbeat kept working. After sending the network status `55 AA 00 03 00 01 06 09`, a 79-byte stream arrived: an acknowledgement and six DP reports. The original mechanism, which stored only the last response, was hiding part of the stream; a full capture made it possible to recover all the frames.

The factory capture showed a similar sequence after status 04. Replaying `55 AA 00 03 00 01 04 07` made it possible to implement initial synchronization in ESPHome. This is the observed behavior of one particular device, not a guarantee for every Tuya MCU.

## 10. Power control

When a powered-on and a powered-off computer were simulated, the STC sent, respectively:

```text
55 AA 03 07 00 05 01 01 00 01 01 12
55 AA 03 07 00 05 01 01 00 01 00 11
```

Commands for writing DP 1:

```text
ON:  55 AA 00 06 00 05 01 01 00 01 01 0E
OFF: 55 AA 00 06 00 05 01 01 00 01 00 0D
```

| PC state | Command | Power SW reaction |
|---|---|---|
| OFF | ON | 156 ms |
| ON | ON | No pulse |
| ON | OFF | 155 ms |
| OFF | OFF | No pulse |

So the STC takes the Power LED state into account rather than simply closing the contacts on every command. When the physical button was emulated, the measured pulse was about 230–231 ms.

## 11. A Reset that turned out not to be quite a Reset

DP 101 accepts values 0–2. Writing one (`55 AA 00 06 00 05 65 04 00 01 01 75`) caused Power SW to be held for 7810 ms — roughly 50 times longer than a normal power-on pulse. On a real PC this can force a shutdown and lose unsaved data. A separate hardware Reset has not been confirmed.

![Comparison of pulse durations](/posts/tuya-usb-pc-power-switch-esphome/en/pulses.svg)

During the long pulse, some UART requests went unanswered. The function therefore remains experimental; in the component it is disabled by default and protected against being triggered again within 20 seconds.

![Schematic timing diagrams](/posts/tuya-usb-pc-power-switch-esphome/en/pulse-timing.svg)

## 12. The RF module

![RF module on the back side](/posts/tuya-usb-pc-power-switch-esphome/IMG_6615.jpeg)

![Close-up of the RF module](/posts/tuya-usb-pc-power-switch-esphome/IMG_6618.jpeg)

The module has a crystal marked 13.52127 MHz. The marking alone is not enough to reliably determine the radio channel frequency or the receiver model.

Ghidra revealed the strings `rf_study`, `rfstudy_exit`, `rf_shortstudy`, `rfshortstudy_exit`, and `rfstudy_send`, and made it possible to reconstruct the commands:

```text
Start: 55 AA 00 33 00 02 01 01 36
Exit:  55 AA 00 33 00 02 01 02 37
```

The expected responses were not observed in the tests I ran. The presence of handlers in the SDK does not guarantee that they are active. The functional criterion for learning is a change in how Power SW reacts to a test remote button before and after the procedure.

DP 102 is implemented as a control for RF remote availability with inverted logic: 0 means enabled, 1 means disabled. Fully reconstructing the learning procedure remains an open task.

## 13. A custom ESPHome external component

After a series of experimental YAML configurations, I moved the implementation into a separate reusable component:

[tuya_ewelink_wifi_computer_power_reset_switch_usb](https://github.com/SomeBlackMagic/ESPHome-External-Components/tree/master/components/tuya_ewelink_wifi_computer_power_reset_switch_usb).

```text
components/tuya_ewelink_wifi_computer_power_reset_switch_usb/
├── README.md
├── __init__.py
├── tuya_mcu_state.h
├── tuya_usb_pro.cpp
└── tuya_usb_pro.h
```

UART is a stream of bytes, not of ready-made messages. The parser looks for 55 AA, checks the length and SUM8, resynchronizes after corrupted frames, and discards an incomplete frame after 250 ms. The maximum buffer size is 512 + 7 bytes; this is a limit of the implementation, not of the protocol as a whole.

The state registry checks the ID, type, and allowed value. State is updated only from valid version 03 reports with CMD 07, never from a sent command or an ACK. The main functions are considered ready once DPs 1, 38, 40, and 102 have been received.

At startup, the component sends status 03/04 after 500 ms and, if necessary, repeats it after 2 seconds, for no more than three transmissions in total. The component itself does not write any DPs at startup. The RF inversion is hidden from the Home Assistant user.

## 14. Using the component

```yaml
external_components:
  - source: github://SomeBlackMagic/ESPHome-External-Components@master
    components:
      - tuya_ewelink_wifi_computer_power_reset_switch_usb

bk72xx:
  board: generic-bk7231n-qfn32-tuya

uart:
  id: mcu_uart
  rx_pin: P10
  tx_pin: P11
  baud_rate: 9600
  data_bits: 8
  parity: NONE
  stop_bits: 1
  rx_buffer_size: 512
```

This is a fragment, not a complete configuration. The full example and the entity parameters are in the repository's README. For stable operation, it is better to pin a specific commit instead of master.

## 15. Result

![Control path before and after replacing the firmware](/posts/tuya-usb-pc-power-switch-esphome/en/before-after.svg)

On 21 December 2026 I tested the final PC Power On entity through the ESPHome API: with the virtual PC off, it produced a 156 ms pulse; with it on, a repeated command did not close the contacts. The main function is now confirmed at the component level.

| DP | Purpose | Status |
|---:|---|---|
| 1 | Power | Confirmed |
| 7 | Unknown | Under investigation |
| 38 | Presumed reset mode | Semantics not confirmed |
| 40 | Child Lock | Implemented; needs further functional testing |
| 101 | Experimental Reset | Long Power SW hold confirmed |
| 102 | RF remote availability | Implemented |

Still to be investigated are RF learning, DP 7, the modes of DP 38 and DP 101, and whether the STC firmware can be read out. The bench can be used for regression testing of new versions.

![Research methods](/posts/tuya-usb-pc-power-switch-esphome/en/research-method.svg)

## Conclusion

The original task was to get away from repeated cloud authorization and dependence on Tuya. In the end, I had to study the hardware architecture, two microcontrollers, and the factory firmware, reconstruct the UART protocol, capture real traffic, and build a dedicated hardware bench.

It was the combination of static analysis in Ghidra, passive UART capture, and active experiments that made it possible to separate assumptions from confirmed results. The documentation did not always match the device, an ACK did not mean the operation had been carried out, and the supposed Reset turned out to be an almost eight-second press of the power button.

As a result, the original hardware is preserved, and the cloud control path has been replaced by the local ESPHome API. Controlling the power of my own computer no longer requires contacting the manufacturer's cloud.

That is exactly how I wanted the device I bought to be: controlled by me, not by the manufacturer's cloud.

## Source code and tools

- [Component source code](https://github.com/SomeBlackMagic/ESPHome-External-Components/tree/master/components/tuya_ewelink_wifi_computer_power_reset_switch_usb)
- [ESPHome](https://esphome.io/)
- [LibreTiny](https://docs.libretiny.eu/)
- [Ghidra](https://github.com/NationalSecurityAgency/ghidra)
- [tio](https://github.com/tio/tio)
- [aioesphomeapi](https://github.com/esphome/aioesphomeapi)
- [stcgal](https://github.com/grigorig/stcgal)
