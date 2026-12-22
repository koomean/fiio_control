# JA11 Web Control

A small, dependency-free WebHID controller for the FiiO/JadeAudio JA11.
It reads and controls device volume, headset mic/remote detection, USB Audio
Class mode, built-in EQ programs, and the five-band User 1 PEQ. It also shows
live sample rate and firmware, previews PEQ changes, persistently saves them,
and imports/exports User 1 configurations as JSON.

## Redesigned interface

Start the local version below to use this interface. The upstream website
may show a different version.

- The language follows the browser. The globe switches between Thai and English.
  The moon or sun switches the theme. Both preferences stay in this browser.
- Studio, Warm, Bright and Flat are editable examples. The page opens with
  Studio while offline. Selecting a template or importing JSON makes no USB writes.
- Connect to load the device settings. If you already edited the draft, it stays
  visible. **Restore JA11** loads the latest User 1 values into the editor.
- Drag the numbered points, use the arrow keys, or edit a row. Hold Shift for
  larger steps. Undo and redo work with the buttons or Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z
  outside numeric fields.
- The graph estimates the combined response at 48 kHz. Device output volume
  is independent of the User 1 preamp. The hardware EQ program can be different
  from the draft shown in the editor.

## Upstream online version

Open **[JA11 Web Control](https://cyfine.github.io/ja11-web-control/)** in a
desktop Chromium browser, connect the dongle directly, then select **Connect
JA11** and approve the browser's device picker.

WebHID access is granted per website. A JA11 previously approved on localhost
must therefore be approved once again on the GitHub Pages address.

## Run

1. Connect a JA11 running firmware 1.9 or newer directly to the Mac.
2. In this directory, run `npm start`.
3. Open `http://localhost:8787` in a desktop Chromium browser with WebHID, such as
   Chrome, Edge, Opera, or a Codex in-app browser build that exposes device
   permissions. Safari and Firefox do not currently expose WebHID.
4. Select **Connect JA11** and approve the browser's device picker.

Changing headset control or UAC mode restarts the dongle, so reconnect after it
re-enumerates. UAC 1.0 uses USB product ID `0101`, while UAC 2.0 uses `0102`, so
the browser may ask for device permission once in each mode. The User 1
persistent-write command is sent only by **Save to JA11**. **Preview** changes the active sound without committing the
PEQ memory.

## Development

Run the protocol and EQ tests with `npm test`. See [PROTOCOL.md](./PROTOCOL.md)
for the wire format and live-verification record.

This project is an independent interoperability tool and is not affiliated
with FiiO. Protocol details were informed by the Unlicense-licensed
`fiiocontrol-oss` project; see the provenance section in `PROTOCOL.md`.

## License

[MIT](./LICENSE). Bundled fonts and icons have separate licenses for
[DM Sans](./assets/dm-sans-LICENSE.txt), [Noto Sans Thai](./assets/noto-sans-thai-LICENSE.txt)
and [Lucide](./assets/lucide-LICENSE.txt).
