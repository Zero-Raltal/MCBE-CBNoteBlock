# Minecraft Music Command Block Generator

[![Online Demo](https://img.shields.io/badge/online-demo-2b8cbe?style=flat-square)](https://zero-raltal.github.io/MCBE-CBNoteBlock/)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![i18n](https://img.shields.io/badge/i18n-简体中文%20%7C%20繁體中文%20%7C%20English%20%7C%20日本語-8a2be2?style=flat-square)](#languages)
[![Single File](https://img.shields.io/badge/single--file-zero--dependency-important?style=flat-square)](#technical-notes)

[简体中文](README.md) | **English**

> Convert MIDI / NBS / CBND files into Minecraft **Bedrock 1.19+** or **Java 1.13+** music command blocks — or into pure redstone-music structures. Includes in-browser preview, waterfall visualizer, online song library, community uploads, and export to structure files, worlds, NBS and WAV.

---

## Features

- **Multiple input formats** – `.mid` / `.midi` / `.nbs` / `.cbnd`, with notes, instruments, velocities and loop markers parsed automatically.
- **Both editions** – generates the matching `playsound` commands for **Bedrock BE 1.19+** and **Java JE 1.13+**.
- **Accurate commands** – pitch and timing match the source; three timbre modes: **instrument mapping**, **Harp Only**, and **custom sound**.
- **Velocity support** – optionally keep MIDI velocities by grouping notes into volume tiers (increases command block count).
- **Live preview** – built-in Web Audio synth, adjustable playback speed, click/drag the progress bar to seek.
- **Waterfall visualizer** – animated note view with playhead highlight; drops into a low-power mode on frame loss (click the canvas to resume).
- **Manual input helper** – a copy dialog to grab commands one by one, handy on mobile or for manual placement.
- **CBND format** – export a bit-packed `.cbnd` sequence and import it back later; much smaller files.
- **Structure export** – Java `.nbt` and Bedrock `.mcstructure`, loadable directly with a structure block.
- **Bedrock world export** – `.mcworld` with the command block array already built in.
- **Redstone music export** – encodes timing into **repeater delay lines** instead of command blocks; same three output formats.
- **NBS / WAV export** – round-trip back to `.nbs`, or offline-render a `.wav` with the built-in instrument samples.
- **Online library** – search, paging, page jump, random picks; clear status messages when the service is unreachable.
- **Submissions and credits** – keep project authors, composers and submitters distinct. CBND files carry source and license details through local saves and library submissions.
- **Announcements** – startup announcement panel with "load more" paging.
- **Multi-language** – 简体中文 / 繁體中文 / English / 日本語, auto-detected from the browser with a manual switcher.
- **Themes** – Classic Green, Mystic Yellow, Sky Blue, plus follow-system dark mode.

---

## Online Demo

**<https://zero-raltal.github.io/MCBE-CBNoteBlock/>**

No install required — open in a browser.

> Need to turn audio (mp3/wav/…) into MIDI first? Use the companion page: **<https://zero-raltal.github.io/MCBE-CBNoteBlock/Audio2Midi.html>**

---

## Supported Formats

| Input | Notes |
| --- | --- |
| `.mid` / `.midi` | Standard MIDI format 0/1, multi-track merged, note on/off and program changes handled |
| `.nbs` | Note Block Studio v0 / v1 / v2 / v3 / v4 / v5 / v6 |
| `.cbnd` | Bit-packed sequence exported by this tool; re-importable, smaller |

| Export | Output | Notes |
| --- | --- | --- |
| Command music · Bedrock structure | `.mcstructure` | Command block array, load with a structure block |
| Command music · Java structure | `.nbt` | Java structure file |
| Command music · Bedrock world | `.mcworld` | Open the world and the array is already built |
| Redstone music · Bedrock structure | `.mcstructure` | Repeater delay line circuit, no command blocks |
| Redstone music · Java structure | `.nbt` | Same, Java block states |
| Redstone music · Bedrock world | `.mcworld` | Same, ready to open and listen |
| CBND sequence | `.cbnd` | Bit-packed, re-importable |
| NBS project | `.nbs` | Back into Note Block Studio |
| Audio file | `.wav` | Offline render with built-in samples |
| Command text | `.txt` | Plain text command list |

---

## Usage

### 1. Upload a file

Click **Upload file** and pick a `.mid` / `.midi` / `.nbs` / `.cbnd` file. On success the page reports note count, duration and instrument groups.

You can also pick a song from the **online library** — it loads and previews immediately.

### 2. Tune the options (optional)

- **Platform**
  - **BE 1.19+** – Bedrock command syntax, supports custom sounds.
  - **JE 1.13+** – Java command syntax, uses `minecraft:block.note_block.*`.
- **Timbre mode**
  - **Instrument mapping** – map MIDI programs / NBS instrument IDs to game sounds.
  - **Harp Only** – collapse all melodic instruments to harp; fewer commands.
  - **Custom sound** – Bedrock only, e.g. `note.pling`; affects command generation only, not preview.
- **Octave shift** – transpose everything by up to ±4 octaves.
- **Velocity** – group by velocity for finer dynamics (more command blocks).
- **MIDI optimize** – snap to 20 tick/s to avoid rhythmic drift.
- **Scoreboard** – the objective name only affects generated commands, not `.cbnd` export.
- **Preview speed** – 0.10x to 5.00x.
- **Language / theme** – top-right dropdowns; language has a "follow browser" option.

### 3. Preview

Press **Play** to hear it in the browser. Drag or click the progress bar to seek; **Stop** halts and resets.

### 4. Get the commands

The lower part of the page lists:

1. **Chat input** – scoreboard creation and init commands.
2. **Impulse command block** – resets progress.
3. **Repeating command block** – increments the tick score each tick.
4. **Chain command blocks** – all generated `playsound` commands, each with its own copy button.

### 5. Copy or export

- Per-command **Copy** button.
- **Copy loop commands** / **Copy chain commands** for bulk copy.
- **Export** dropdown for any format in the table above.
- Commands are regenerated for the selected platform before export, so platform/format mismatch cannot produce wrong commands.
- **Enter commands manually** opens the copy dialog.

### 6. Placing command blocks in game

1. Run the scoreboard commands in **chat**.
2. **Impulse block** (against the repeating block) resets the score.
3. **Repeating block** (unconditional, redstone-controlled) increments the tick.
4. **Chain blocks** (unconditional, always active) in generated order, containing the `playsound` commands.

> Chain order rarely matters (playback is gated by the `t` score), but keeping the generated order is recommended.
> With structure export the array is placed for you; with `.mcworld` just open the world.

### 7. Redstone music export

Pick a "Redstone music" export format to use **redstone circuitry** instead of command blocks:

- **Circuit style**
  - **Default** – splits the timeline into rows by "Row length", up to 22 note blocks per step.
  - **NBS Classic** – ports the Note Block Studio layout; no simultaneous-note cap (width controlled by "Notes per row").
- **Row length** – target length along Z per row, multiple of 16, 16–256. Larger = flatter and fewer rows.
- **Notes per row** – notes per row in NBS Classic style (even number).
- **Circuit block ID** – block used to replace the supporting stone, e.g. `minecraft:oak_planks`. Empty = stone.

> ⚠ The layer directly under redstone dust must be a conductive full block, otherwise note blocks will not trigger. A wrong ID can make the game fail to recognize the block.

Before export the page reports notes, repeaters, dust, rows, layers, size and max simultaneous notes, and warns when:

- notes are dropped because "too many notes at once" (with the per-step capacity);
- a row cannot be filled to the target row length (structure still works, edges uneven);
- notes are too high or too low for note blocks (F#3–F#5) and have been adjusted.

---

## Online Library

Data comes from **`https://api.c.zero0.asia`**.

- Search by name, or `#ID` for an exact match.
- Paging, page jump, and sorting (time / name / duration / instrument groups / downloads, asc or desc).
- The home page recommends up to four songs. Press the round play button to play, pause or resume. The current song is highlighted in both lists. Select text anywhere else on the card without changing playback.
- Cards show credits, license and instruments. The number by the download icon counts downloads. Shared MIDI and schematic names appear beside the import label. Choose **Details** for full names, instruments, song parameters and tags.
- **Filter this page** uses only the information available for the current page. Songs missing the selected field are left out. Choose **All** and then **View info** to read one song without interrupting playback or a local submission.
- **Original pitch on all platforms** refers only to pitch. **JE needs pitch changes** means some notes fall outside the note block range. Java Edition commands and redstone note blocks in both editions shift those notes by octaves. Bedrock `/playsound` keeps the original pitch. **Details** shows the song and note block ranges, with notes in range in green and notes outside in amber. The labels do not assess redstone timing.
- When a search returns nothing the page suggests translating the title into Simplified Chinese and retrying (the library is mostly Chinese titles).
- When the service is down (tunnel closed, timeout) the status bar explains why instead of failing silently.

### Submissions and credits

Local import, playback and ordinary exports do not require submission. Once a local file loads, choose **Add credits and submit** to see a live playlist card and the fields that will be saved. Press Enter or type a comma to add a tag. Select × to remove it.

1. Check the title, **project author** and original composer. Enter the submitter’s public name separately. The form reads existing NBS credits and leaves the public description blank so local notes stay private. For MIDI and schematic imports, only the import type is shared by default. Check **Also publish the imported file name** to include the name in your submission.
2. Select the genre, source and project license. Adaptations, arrangements of public domain works and reposts require a source link and the basis for sharing. Preserve the original credits and terms when reposting. Explain any custom terms. Omit private messages and personal contact details.
3. **Save credited CBND** creates a local copy, even offline. **Submit for review** requires permission for conversion, listing, playback and download. The page checks for duplicates before sending the credited CBND. A duplicate or failed check stops the upload. The 512 KB limit includes credits. Hourly quotas still apply.
4. After loading a credited file or library entry, view or copy its credits below the player. Ordinary exports retain the file’s existing credits. NBS exports include source and license details in the description. Missing information stays unspecified.

Credits and terms are supplied by the submitter and need review. To report missing credits or an unauthorized upload, use [repository issues](https://github.com/Zero-Raltal/MCBE-CBNoteBlock/issues) with the song ID, a public source and the requested correction. Keep private proof out of public reports.

See [credit format and integration notes](docs/credits.md) for the file layout, server expectations and offline tests.

---

## Languages

- **简体中文 / 繁體中文 / English / 日本語**.
- Defaults to the **browser language** (`zh-Hant` / `zh-TW` / `zh-HK` / `zh-Mo` → Traditional, `zh-CN` / `zh-SG` / `zh` → Simplified, `ja` → Japanese); anything else falls back to **English**.
- The top-right dropdown switches manually and remembers the choice; "follow browser" clears it.
- Can be forced via URL: `?lang=zh-CN`, `?lang=zh-TW`, `?lang=en`, `?lang=ja`.
- Traditional Chinese uses **Taiwanese wording** (e.g. 音樂產生器, 載入更多, 匯出, 配額重置倒數計時), not a character-level conversion.

---

## Technical Notes

- **Single file, zero dependencies** – all HTML/CSS/JS inlined in one `.html`; double-click to run, no server or build required.
- **MIDI parsing** – standard MIDI (format 0/1), tracks merged, note on/off and program changes handled.
- **NBS parsing** – Note Block Studio v0–v6, including instruments, layers, custom sounds and loop markers.
- **CBND** – bit-packed notes/instruments/ticks; loop markers encoded separately.
- **Audio synthesis** – Web Audio API with built-in OGG samples (Base91-encoded, LZ77-compressed, decompressed at runtime), playback rate tuned per note; timbres taken from in-game note blocks.
- **Command generation** – a scoreboard `t` counts ticks; `playsound` commands are emitted per platform to trigger each note exactly.
- **Structure generation** – command block arrays (Java `.nbt` / Bedrock `.mcstructure`) with signs and buttons.
- **World generation** – a ZIP writer (deflate-raw + CRC32C), `level.dat`, sub-chunks and LevelDB log records are built in the browser to produce a working `.mcworld`.
- **Redstone generation** – timing becomes repeater delay lines (0.1 s per cell), note blocks hung off redstone dust and fired in order; supports are auto-filled and button faces re-checked.
- **Waterfall** – Canvas rendering bucketed by tick, playhead highlighted, low-power mode on frame loss.
- **i18n** – English source strings are compiled into 4-hex short keys (with an English table kept inside the dictionary) so the same sentence is not duplicated across code and dictionary.

### Browser requirements

- Recent Chrome / Edge / Firefox (`CompressionStream` is required for `.mcworld` export).
- Web Audio (preview) and Canvas 2D (waterfall).

## Changelog (recent)

- **2026.12.19** – Added multi-language support (Simplified Chinese / Traditional Chinese / English / Japanese) with browser auto-detection and a manual switcher; Traditional uses Taiwanese wording.
- **2026.12** – Online library moved to an API (`api.c.zero0.asia`): search, paging, random picks, a "translate the title and retry" hint on empty results, community uploads (SHA-256 pre-check, per-IP hourly quota, admin review), quota countdown, paged announcements.
- **2026.12** – Redstone export refined: "Circuit style (Default / NBS Classic)", "Notes per row", full pre-export statistics and three feasibility warnings.
- **2026.10.12** – Added redstone music export (repeater delay lines encode timing, playable right after import); dead code cleanup.
- **2026.9.30** – Minor performance update.
- **2026.9.27** – Optionally keep note velocities; Bedrock command compression improved.
- **2026.9.26** – Added `.mcworld` export; exports consolidated into a dropdown; commands regenerated per platform on export.
- **2026.9.18** – Added Bedrock `.mcstructure` export.
- **2026.9.13** – Added Java edition support with `.nbt` export.
- **2026.8.28** – Added the online library.
- **2026.8.21** – Added the MIDI optimize option (20 tick/s snapping).
- **2026.8.16** – Introduced the CBND format.
- **2026.8.14** – Added themes; MP3 samples replaced with OGG + Base91.
- **2026.8.13** – Rewrote note extraction and MIDI conversion to match NBS / in-game playback.
- **2026.8.10** – Fixed Linux / Firefox preview, large MIDI files, and legacy NBS parsing.

The full changelog is available in the startup dialog and in the commit history.

---

## FAQ

**The exported structure makes no sound in game.**
Redstone music needs a conductive full block under the dust; for command music, make sure the scoreboard objective matches and the blocks are ordered impulse → repeating → chain.

**Why are some notes dropped?**
In the default circuit style each step can only hold so many note blocks (redstone delay line length). The page reports the drop count before export; switch to **NBS Classic** to remove the simultaneous-note cap.

**`.mcworld` export fails or says the browser does not support compression.**
You need a recent Chrome / Edge / Firefox (`CompressionStream`).

**I uploaded a song but cannot find it in the library.**
Uploads go through admin review and appear only after approval; the page shows the review ID.

---

## Author

- **Author**: ZeroRaltal
- **License**: MIT
- **Repository**: [GitHub](https://github.com/Zero-Raltal/MCBE-CBNoteBlock)
- Issues and pull requests are welcome.

---

## License

The [MIT License](LICENSE) covers the software and its documentation. Check permissions separately for music, arrangements and project files. An unspecified license does not grant permission to repost.

---

*Made with ❤️ by ZeroRaltal*
