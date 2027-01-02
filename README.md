# VISION FORGE

Version 0.6.1. An iPhone and iPad patch editor and patch library for the Roland n/vision
wavetable synthesizer. The name and the bundle id `net.kktp.visionforge` are placeholders.

Not affiliated with or endorsed by Roland. n/vision is a Roland product name.

## What the synth allows

From the Reference Manual (eng01, MIDI chart version 1.01):

- **No System Exclusive.** A patch cannot be requested from the synth or sent to it over MIDI.
- **61 Control Changes** are recognised on a part channel; the panel transmits 48 of them
  (pp. 76-77). They cover nearly the whole panel plus P-MOD X / LFO / Env, S-MOD Drive and
  Filter Type.
- **Menu-only settings have no CC:** S-MOD table, velocity, EQ, step LFO, drawing, chorus/MFX,
  delay and reverb type.
- **Backup is a file** over USB mass storage (pp. 35-36), in a format the manual does not describe.

So the app works two ways:

- **Live, over Control Change.** A snapshot is the set of CC values the app knows; the rest of the
  sound comes from whichever patch is selected on the synth (the "base patch").
- **Offline, on the backup file.** `NVISIONBackup.svd` holds all 240 patches complete. The app
  renames them, rearranges slots, and saves single patches as files. Layout notes are at the top
  of `js/nvision/svd.js`. The parameters inside a patch record are not decoded yet, so a patch is
  moved as a whole and cannot be edited offline.

## Using it

- **Edit**: every control MIDI can reach, per part (Lower / Upper). A dashed control is one the app
  has not heard yet: the synth cannot report its settings, so a value becomes known when you set
  it in the app or move it on the panel. Tap a control to put it in the bar at the bottom, which
  has one-step buttons; tap its name there for details. "Send" sends every known value.
- **Library**: snapshots, one `.nvsnap` file each. On iOS they are in Files > On My iPhone/iPad >
  VISION FORGE > Snapshots. "Factory" is the manual's 96 patch names.
  "Backup" opens a synth backup file: tap a slot to rename it, set its category, copy, swap or
  move it, or save it as a `.nvpatch` file. "Save file for RESTORE" writes `NVISIONBackup.svd`
  (iOS: Files > VISION FORGE > Restore) to copy into the synth's RESTORE folder.
  "Patterns" inside Backup lists the 96 sequencer patterns; tap one for the step editor: a grid of
  16 steps by two octaves per page, for either part, with velocity, tie, length and tempo.
- **MIDI**: ports, part channels, Bluetooth MIDI pairing, the hardware checks, and the log.

## Hardware checks (do these first)

The manual does not say how a CC value maps to a switch position or a bipolar depth, whether
MANUAL transmits the panel, or whether a part accepts Program Change. The MIDI tab walks through
eight checks. The app learns switch positions from what it hears; "Copy report" gives the rest as
text. Until then:

- switch positions use value = position number (0, 1, 2 ...), on/off sends 0 and 127;
- bipolar depths are shown as "≈", assuming 64 is the centre;
- every control still sends the plain 0-127 value shown in the bottom bar.

USB: on a computer the n/vision needs Roland's driver. iOS cannot install drivers, so the unit only
appears over USB-C if it is class compliant. Otherwise use the MIDI sockets through an interface
or a Bluetooth MIDI adaptor.

## Running it

```
npm install
npm test          # 27 tests, no hardware needed
npm start         # http://localhost:8080  (add ?demo to force the simulated synth)
```

In desktop Chrome or Edge the page uses Web MIDI, so the hardware checks can be run from a Mac
with Roland's driver before the iOS app is built. Elsewhere it talks to a simulated synth.

On a Mac with Xcode:

```
npm run ios:setup -- YOURTEAMID
```

## Layout

| Path | What |
|---|---|
| `js/nvision/params.js` | the 61 controls: CC, section, manual range, guessed scale |
| `js/nvision/patch.js` | part state, snapshot file format, what was heard from the panel |
| `js/nvision/svd.js` | the backup file: layout, slots, rename, copy/swap/move, patch files |
| `js/nvision/checks.js` | hardware checks and the report |
| `js/nvision/link.js` | send queue (newest value per control) |
| `js/nvision/sim.js` | simulated synth for the demo and tests |
| `js/transport.js` | CoreMIDI plugin, Web MIDI, or the simulator |
| `js/store.js` | snapshot files and settings |
| `plugins/nvision-midi` | Swift CoreMIDI plugin: channel messages in and out, Bluetooth pairing |

## Not verified yet

- The Swift plugin has not been compiled. The GitHub Actions workflow builds it for the iOS
  Simulator once the project is in a repository.
- Nothing has been run against a real n/vision.
- The backup reader was checked against one real backup (system program 1.01): it reads all 96
  factory names and categories as the manual lists them and writes the file back byte for byte.
  An edited file has not been restored to a unit. No checksum was found in the file, which is
  not proof there is none. Keep the original backup.
- Whether patterns refer to patches by slot number is not known; if they do, moving a patch
  changes what a pattern plays.
