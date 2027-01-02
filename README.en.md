# Minecraft Music Command Block Generator

[![Online Demo](https://img.shields.io/badge/online-demo-2b8cbe?style=flat-square)](https://zero-raltal.github.io/MCBE-CBNoteBlock/)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![i18n](https://img.shields.io/badge/i18n-简体中文%20%7C%20繁體中文%20%7C%20English%20%7C%20日本語-8a2be2?style=flat-square)](#languages)
[![Single File](https://img.shields.io/badge/single--file-zero--dependency-important?style=flat-square)](#technical-notes)

[简体中文](README.md) | **English**

> Drop in a MIDI, NBS or CBND score to copy Minecraft commands, build a command block array or redstone circuit, or convert the score to WAV, NBS or CBND. Supports **Bedrock 1.19+** and **Java 1.13+**.

## Quick start

Open [index.html](index.html) in a browser. The latest site announcement appears in the center. Under **Open a score**, choose a local file or open **Song library**. You can also drop a score anywhere. If you have a recording, start with **Audio to MIDI**. Local score parsing, playback, rendering and export work offline.

Choose an **Output type**. You can switch between all three with the same score.

| Output type | First view | What you can do |
| --- | --- | --- |
| Commands (default) | 3D view | Export a structure or Bedrock world directly, or switch to the command list for manual placement |
| Piano | 3D view | Preview an 88-key upright piano and export a Bedrock world or structure |
| Redstone | 3D view | Inspect the circuit, adjust rows and supports, and export a structure or a Bedrock world |
| Convert | Waterfall and format selector | Choose WAV audio, an NBS project or a CBND sequence |

Use the bottom bar to listen. On phones, tap the sliders icon at the top left to open **Options**. If the circuit drops notes or a vertical command chain exceeds the build height, tap the yellow warning to open the relevant setting. The export button at the top right shows the file extension. Click it to download.

To explore an example without a score, select **Commands**, **Piano** or **Redstone**, click **View sample**, then click **Back** to return to the announcement.

---

## Features

- **Multiple input formats** – `.mid` / `.midi` / `.nbs` / `.cbnd`, with notes, instruments, velocities and loop markers parsed automatically.
- **Both editions** – generates the matching `playsound` commands for **Bedrock BE 1.19+** and **Java JE 1.13+**.
- **Accurate commands** – choose **Default mapping**, **Similar mapping**, **Harp Only** or **Custom sound**.
- **Velocity support** – optionally keep MIDI velocities by grouping notes into volume tiers (increases command block count).
- **Live preview** – built-in Web Audio synth, adjustable playback speed, click/drag the progress bar to seek.
- **3D view** – inspect the build in orthographic, top or perspective view, reveal lower layers, follow playback and save PNG snapshots.
- **Waterfall visualizer** – animated note view with playhead highlight; Studio can simplify effects during sustained stutter and restore them automatically.
- **Manual import** – copy commands in order from a dedicated results tab, useful for placing command blocks on mobile.
- **CBND format** – export a bit-packed `.cbnd` sequence and import it back later; much smaller files.
- **Structure export** – Java `.nbt` and Bedrock `.mcstructure`, loadable directly with a structure block. Java also supports `.schem` for WorldEdit.
- **Bedrock world export** – `.mcworld` with the command block array already built in.
- **Redstone music export** – encodes timing into **repeater delay lines** instead of command blocks; same three output formats.
- **NBS / WAV export** – round-trip back to `.nbs`, or offline-render a `.wav` with the built-in instrument samples.
- **Online library** – search, paging, page jump, random picks; clear status messages when the service is unreachable.
- **Community upload** – submit the current song to the library: local SHA-256 duplicate pre-check, per-IP hourly quota, visible only after admin approval.
- **Announcements** – choose **All announcements** on the start screen or **News** in the top bar to browse earlier entries. Retry a failed request in place. Add `?notice=false` to the URL to hide announcements and skip the request.
- **Multi-language** – 简体中文 / 繁體中文 / English / 日本語, auto-detected from the browser with a manual switcher.
- **Themes** – dark by default on first use. Select light mode or follow the system in **Preferences**.

---

## Online Demo

The [upstream demo](https://zero-raltal.github.io/MCBE-CBNoteBlock/) may differ from this branch.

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
| Command music · Java structure | `.nbt` / `.schem` | Vanilla structure blocks / WorldEdit, including commands, facing and automatic activation |
| Command music · Bedrock world | `.mcworld` | Open the world and the array is already built |
| Redstone music · Bedrock structure | `.mcstructure` | Repeater delay line circuit, no command blocks |
| Redstone music · Java structure | `.nbt` / `.schem` | Note pitches, instruments, repeater delays and signs |
| Piano · Bedrock | `.mcstructure` / `.mcworld` | Upright piano with a lever, sign and internal command chains |
| Redstone music · Bedrock world | `.mcworld` | Same, ready to open and listen |
| CBND sequence | `.cbnd` | Bit-packed, re-importable |
| NBS project | `.nbs` | Back into Note Block Studio |
| Audio file | `.wav` | Offline render with built-in samples |
| Command text | `.txt` | Plain text command list |
| 3D snapshot | `.png` | **Snapshot** saves the current angle and visible layers |

---

## Usage

### Import a Java build with WorldEdit

Select **Commands** or **Redstone** → **Java** → **WorldEdit (.schem)**. Both Studio and Classic export [Sponge Schematic v2](https://github.com/SpongePowered/Schematic-Specification/blob/master/versions/schematic-2.md) offline using Java 1.19.2 block data. For a vanilla structure block, keep `.nbt` instead.

1. Put the file in WorldEdit's `schematics` folder, e.g. `demo.schem` for commands or `demo_redstone.schem` for redstone.
2. In a clear area with editing permissions, use `//schem load demo` (or `//schem load demo_redstone`), then `//paste -a`. The `-a` flag skips air, so existing obstacles stay in place.
3. For command music, create and initialize the scoreboard objective as shown in the app. Servers must enable command blocks.

Each side is limited to 65,535 blocks. The browser exporter allows a bounding volume of 67,108,864 cells including air. If necessary, use the compact layout, adjust redstone row span or shorten the score. World height and server limits still apply.

### 1. Open a score

Use **Choose a file** under **Open a score**, or drop a `.mid`, `.midi`, `.nbs` or `.cbnd` file. The panel shows the filename, note count and duration. A failed import leaves the previous score available. **Recent scores** keeps up to six local files in memory, limited to 16 MiB per file and 32 MiB in total. Reloading or closing the page clears this list.

**Song library** shows random picks and all songs on one page. Selecting a song loads it and starts playback. Once a score is open, the library button moves to the top bar.

### 2. Adjust settings for your output

**Commands** and **Redstone** share the game edition setting. Both **Commands** and **Piano** support scoreboard names and velocity grouping. Custom Bedrock sounds are only available in **Commands**. **Redstone** offers circuit styles and support materials. **Convert** lets you choose a file type directly. Only WAV offers a sample rate. CBND v2 preserves original keys and fine pitch in cents. Playback, WAV and commands support fine pitch; redstone note blocks do not.

**Piano (Studio, Bedrock only):** Select **Piano**, then import a score or choose **View sample**. The black concrete upright spans A0–C8 with 52 smooth quartz keys and 36 black terracotta keys. The original instrument mapping plays while `fill` commands lower the corresponding keys by one block. Harp F♯4 moves the black key at MIDI 66. Percussion sounds do not move keys. The animation rounds fine pitch to the nearest semitone and folds out-of-range notes by octaves without changing the audio.

- Import the world for a complete piano. Use Bedrock 1.21.60 or newer with command blocks enabled and a simulation distance of 12 chunks. Stay near the center during playback.
- **Structure:** The entire piano exports to one `.mcstructure` file. Use a loader that supports large structures and allow 64 × 150 × 232 blocks of space. Load without rotation or mirroring.
- Find the lever and sign on the platform under the center of the keyboard. Flip the lever to play. Switching it off triggers a reset via a redstone torch. The internal commands set up the scoreboard. Use different objective names for multiple instruments in one world.
- Invisible light blocks illuminate the space beneath the raised keyboard and inside the cabinet. Viewed from above, each white key has a one-block white concrete border along its bottom and right edges only. The right border stops at a black key instead of shifting inward. Each two-block-wide black key is centered over the seam between adjacent four-block-wide white keys. Recesses allow the keys to move independently. Polished blackstone, deepslate tiles, gilded blackstone and gold detail the lid, music desk, front and sides. Pressed white keys sit flush with the key bed, and pressed black keys sit flush with resting white keys. Unison parts share a key. Each press lasts up to three game ticks; consecutive hits one tick apart keep the key down.

**Mini World** exports a standalone ZIP directly. Default and NBS Classic share a single folded structure with a button at (0, 9, 2). Choose from 24 settings across drums, electronic and mixed instruments. The 16 default mappings are player-calibrated. The description lists the license, duration, ticks and notes. The v9 thumbnail format was confirmed in-game. Do not open v1–4 music maps.

**Official version (user-tested):** Create an empty world and return to the world list. Verify that it is the new world, then delete only the files inside its `M0` folder. Keep the folder. Extract the ZIP and copy all files from `w<number>/m0/` directly into the empty `M0` folder. Reopen the new world without restarting the game. Windows 0.44.2 uses the entire exported world folder instead.

See [implementation notes and validation (Chinese)](docs/mini-world.md).

- **Platform**
  - **BE 1.19+** – Bedrock command syntax, supports custom sounds.
  - **JE 1.13+** – Java command syntax, uses `minecraft:block.note_block.*`.
- **Timbre mode**
  - **Default mapping** – map MIDI programs or NBS instruments to game sounds.
  - **Similar mapping** – layer game sounds by MIDI program or percussion key. Changing the mapping reads the original MIDI while keeping the playback position and submission draft.
  - **Harp Only** – collapse all melodic instruments to harp; fewer commands.
  - **Custom sound** – Bedrock only, e.g. `note.pling`; affects command generation only, not preview.
- **Octave shift** – transpose everything by up to ±4 octaves.
- **Velocity** – group by velocity for finer dynamics (more command blocks).
- **MIDI optimize** – snap to 20 tick/s to avoid rhythmic drift.
- **Scoreboard** – the objective name only affects generated commands, not `.cbnd` export.
- **Preview speed** – choose a preset on the playback bar or fine-tune it under **…** from 0.10× to 5.00×. WAV always renders at the original speed.
- **Language and theme** – open **Preferences** in the top bar. The language can follow the browser.
- **Preview updates** – to pause automatic 3D updates, clear **Update preview automatically** under **View**. Click **Update 3D** or press `Ctrl` / `⌘` + `Enter` to apply changes.
- **Settings files** – open **Configuration files** in **Preferences** to load or save JSON. Files include the output type, format, layout, sound, speed and view preferences and exclude scores and file paths. Select **Apply settings** after editing JSON. Invalid settings leave the current values intact.

### 3. Inspect the build and listen

Use the playback bar to play, pause or return to the beginning. Open **…** to advance by one tick with `+1t`, enter a tick or jump to the next note, previous note or a time marker. Drag the playhead or use the seek button in a note block’s details. Enable **Follow playback** under **View** to move the camera to the active notes. Manual rotation, zoom or pan exits follow mode.

| Action | Controls |
| --- | --- |
| Orbit, pan, zoom | Drag to orbit, right-drag or Shift-drag to pan, scroll to zoom. On touchscreens, use two fingers to pan and pinch |
| Perspective camera | Scroll to move the camera along the cursor ray. Right-drag to move across the view. |
| Ortho and Perspective | Focus the canvas. `W` / `S` move forward and back horizontally, regardless of pitch. `A` / `D` strafe, Space rises and `Shift` descends |
| Focus or reset | Double-click a block to focus. Press `F` or click **Reset** to restore the initial view |
| Inspect | Hover for block type, relative position and available pitch, delay or tick data |
| Read command direction | Arrows point along the chain. A solid dot points out of the face, a ring points into it |
| See inside | Open **View** at the top right to increase **Layer separation**, hide supports or limit the visible height. Above 512 layers, enter the highest visible Y value or clear the field for all layers |
| Keyboard | In top view, focus the canvas and press Space to play or pause. Use arrow keys to orbit, Shift with arrows to pan and `+` / `-` to zoom. On the timeline, Left and Right seek about one second. Home and End jump to the first and last ticks |

Only world previews use the ground setting, with grass above and dirt below. Structure and `.schem` previews skip the ground but still offer an optional grid. Layer spacing and visibility never crop exports. If a large preview pauses, select **Continue rendering** to try the current layout. If it still exceeds the safety limit, shorten the score or choose a more compact layout.

Distant digits soften and fade as they shrink. Small projections use simpler circuit parts and merge adjacent solid blocks of the same color. Moving closer restores detail. Picking and exports still use the original blocks.

**Preferences → Adjust visual quality automatically** is on by default. Sustained stutter reduces the rendering resolution and refresh rate first, then disables shadows and simplifies waterfall effects if necessary. Quality returns in stages after performance stabilizes. The preference stays in this browser and does not affect notes, playback speed, snapshot quality or exports.

#### 3D preview textures

Opening the 3D view draws the model immediately using built-in materials. The browser requests vanilla textures for visible blocks from [Mojang's bedrock-samples repository](https://github.com/Mojang/bedrock-samples/tree/8f675ac1018d3c170a8cc1027421275c7867ad2b/resource_pack/textures/blocks). Faces that fail to load keep their built-in appearance. You can continue working and exporting, or use **View → Retry** to fetch missing textures.

Clear **Load vanilla textures online** under **View** to stop requests. The browser remembers this choice. Local packs and cached textures take priority. When a download is needed, the browser tries the jsDelivr mirror first, then GitHub for the same pinned PNG if the mirror fails. Requests use predefined paths and never include scores or local files. The site does not bundle these textures. See the [repository license](https://github.com/Mojang/bedrock-samples/blob/main/LICENSE.md) and the [Minecraft EULA](https://www.minecraft.net/en-us/eula).

**Local textures take priority.** Open **View → Load local pack**. Choose one unencrypted `.mcpack` or `.zip` resource pack, select multiple block PNGs, or drop the files onto the page. Use assets you have permission to use.

- Bedrock packs can use `textures/blocks/` with names such as `noteblock.png`. Java packs can use `assets/minecraft/textures/block/` with names such as `note_block.png`. Keep the filenames when selecting individual PNGs.
- The preview maps the front, back and side of each command block type, note blocks, instrument bases, common supports, repeater tops and grass. Vertical animation strips use their first frame. Missing faces and unsupported parts retain the built-in appearance.
- Archives can use standard ZIP storage or Deflate. Only matching PNGs up to 4 MiB each are read. If your browser cannot decompress a pack, select the PNGs directly.
- The page reuses textures across score changes. Click **Remove** or reload the page to clear local textures. Textures appear in the preview and PNG snapshots and stay out of settings, share links, structure files and world exports.

### 4. Get the commands

Choose **Commands** to see the array in 3D. Change the scoreboard objective and arrangement in the settings panel. To copy commands, switch to the **Commands** tab next to **3D view**. Selecting **Text file** opens the command list directly. The four groups follow placement order.

1. **Chat input** – scoreboard creation and init commands.
2. **Impulse command block** – resets progress.
3. **Repeating command block** – increments the tick score each tick.
4. **Chain command blocks** – all generated `playsound` commands, each with its own copy button.

### 5. Copy or export

- Search chain commands by number (for example, `#2`), instrument or command text. Click any tick below a command to seek to that point.
- Use **Copy** for one command or select **Manual import** in the results bar. Click the number in the ring, or focus it and press Enter or Space. The number advances only after a successful copy. Progress survives tab switches and settings changes that leave the commands unchanged. A change in command text, order or count, or successfully parsing a file again, clears progress and copied markers. Use **Reset copy progress** at the bottom of **Manual import** to start over.
- **Copy all chains** includes commands outside the search results.
- In **Commands**, set **Output** to **Text file** for a `.txt` list, **Structure** for a structure file or **World** for a Bedrock world.
- For WAV, NBS or CBND, switch to **Convert**. Check the filename and any warnings, then click the export button at the top right.

### 6. Placing command blocks in game

1. Run the scoreboard commands in **chat**.
2. **Impulse block** (against the repeating block) resets the score.
3. **Repeating block** (unconditional, redstone-controlled) increments the tick.
4. **Chain blocks** (unconditional, always active) in generated order, containing the `playsound` commands.

> Chain order rarely matters (playback is gated by the `t` score), but keeping the generated order is recommended.
> With structure export the array is placed for you; with `.mcworld` just open the world.

### 7. Redstone music export

Choose **Redstone** to inspect the circuit layout and support material in 3D. If a chord exceeds the default circuit capacity, click **Use NBS Classic for dense chords** below the warning to rebuild the layout.

- **Circuit style**
  - **Default** – splits the timeline into rows by "Row length", up to 22 note blocks per step.
  - **NBS Classic** – stacks simultaneous notes in layers. Smaller circuits reclaim space for the first row; above nine layers the input expands as needed. Long branches use matching repeaters on every layer to preserve note spacing. Studio playback includes startup time: the stone button releases after 10 redstone ticks, and each torch inverts one tick after its support changes power.
- **Row length** – **Auto** estimates a span from timing and simultaneous notes. Set a multiple of 16 between 16 and 256 to override it. Choose 64 to use the previous default.
- **Notes per row** – notes per row in NBS Classic style (even number).
- **Circuit block ID** – block used to replace the supporting stone, e.g. `minecraft:oak_planks`. Empty = stone.

> ⚠ The layer directly under redstone dust must be a conductive full block, otherwise note blocks will not trigger. A wrong ID can make the game fail to recognize the block.

Before export the page reports notes, repeaters, dust, rows, layers, size and max simultaneous notes, and warns when:

- notes are dropped because "too many notes at once" (with the per-step capacity);
- a row cannot be filled to the target row length (structure still works, edges uneven);
- notes fall outside the note block range (F#3–F#5) and were folded into range.

---

## Online Library

Data comes from **`https://api.c.zero0.asia`**.

Only `index.html` is needed for offline use. The [HTTP contract](docs/library-api.md) and [client, build and test guide](docs/library-client.md) are available in Chinese.

- Search by name, or `#ID` for an exact match.
- Use the page controls to navigate or jump to a page. Sort by upload date, ID, name, duration, instrument groups or download count in either direction.
- Random picks appear above the full list. **Shuffle** changes just the picks. On phones, swipe to see more recommendations.
- Cards in each section have a consistent size and top-aligned titles of up to two lines. Use the arrow on a card to show the full title and available credits, license and upload region below its row. Use the arrow again or press Esc to collapse. Viewing details does not download or play a score.
- The catalog and search results use their existing metadata. When a recommendation only includes a summary, expanding it requests `GET /api/song/{id}`. The song remains playable if the details request fails.
- Press `/` to focus the search box, then press Enter to search immediately.
- Recommendations, lists and search results show locally drawn vinyl records. Each label pattern is seeded by the song ID. Browsing loads song metadata without requesting cover images. Select a song to load the score and start playback. A failed request leaves the current score and search results intact.
- When a search returns nothing the page suggests translating the title into Simplified Chinese and retrying (the library is mostly Chinese titles).
- When the service is down (tunnel closed, timeout) the status bar explains why instead of failing silently.

### Community upload

In Studio, use **Submit to library** at the right end of the playback bar to submit a local file while online. For a library song, the same button becomes **Share** and copies a link. Narrow screens show upload and link icons. Links contain only non-default parameters. Opening a link restores the target (Commands, Redstone, Piano, File conversion or Mini World), generation options, instrument mappings, playback speed and preview settings. Omitted values use the application defaults, not the recipient’s last settings. Press Play when you’re ready to listen.

- Choose a source type and license. By default, derivative works and reposts require a source description. It is optional for original works and works based on public domain material. Switching types preserves your text.
- A blank optional field omits the `source` parameter. When you enter a source, the page trims surrounding whitespace and sends it with the score.
- Submissions always use v2. The server stores source and license fields separately and adds them to downloads. The client removes those fields before hashing the upload with SHA-256. If the duplicate check finds a match, the page skips the file upload.
- Each file can be up to 512 KB. The dialog shows when the hourly quota for your IP address resets.
- The page shows the review ID once your submission enters the **review queue**. The song appears in the library after approval.

---

## Languages

- **简体中文 / 繁體中文 / English / 日本語**.
- Defaults to the **browser language** (`zh-Hant` / `zh-TW` / `zh-HK` / `zh-Mo` → Traditional, `zh-CN` / `zh-SG` / `zh` → Simplified, `ja` → Japanese); anything else falls back to **English**.
- A URL with `?lang=zh-CN`, `?lang=zh-TW`, `?lang=en` or `?lang=ja` overrides the saved preference for that visit. Opening the link leaves your saved choice intact.
- Changing the language in **Preferences** saves your choice and updates the URL while preserving share parameters and the fragment. Simplified Chinese uses a URL without `lang`. Choosing **Auto (browser)** clears the saved preference and removes `lang`.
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
- **3D preview** – WebGL 2 draws instanced blocks. Canvas 2D can draw the same projected geometry where WebGL 2 is unavailable. Redstone uses the export layout. The command array shares coordinates, orientation and layer order with its exporter. Colors identify block types. The view omits game physics, world terrain and surrounding decorations.
- **Large scores** – automatic redstone preview pauses above 60,000 notes or when estimated geometry cost is high. Command previews pause at 150,000 chain commands. Playback, waterfall and export remain available within browser memory limits.
- **i18n** – the workbench strings in `STUDIO_WORDS` share the translation functions with the existing compressed dictionary.

### Interfaces and offline builds

Download either [Studio](index.html) or the [classic interface](classic/index.html) and open that one file in a browser. Library access and optional remote textures need a connection.

Edit [Studio](dev.html) or [classic](classic/dev.html) with the repository directories intact. Both use the same [score core](docs/core.md), [library client](docs/library-client.md) and build script. In browsers load `src/cbnd-v2.js` before `core.js`. The library client `src/library-client.js` can run independently. See the [HTTP contract](docs/library-api.md).

See the [integration guide](docs/integration.md) for standalone modules, the shared score lifecycle and per-interface builds.

NBS export preserves long rests and note positions. For scores longer than 32,767 ticks, some players may display the shorter duration stored in the file header. If a loop starts after tick 32,767, export stops and asks you to adjust the loop or choose a different format.

Studio and Classic read both `.cbnd` versions. Convert → CBND writes only [v2](experimental/CBND-v2.md). On phones open the parameter panel at top left. Optional credits include title, arranger, source and license; local edits are separate from the upload form. v2 retains simultaneous events, loops and trailing silence, quantizes velocity to 8 levels, and uses LZ77 only if smaller. v1 is read-only. Local conversion preserves existing rights without adding a license to unlicensed scores. Online views use the API declaration. Saved copies use the API license first, falling back to the embedded declaration if absent. NBS stores the declaration at the end of the existing description and can be re-imported here.

### Browser requirements

- Recent Chrome / Edge / Firefox (`CompressionStream` is required for `.mcworld` export).
- Web Audio and Canvas 2D. Hardware acceleration is recommended for larger builds.

### Development and verification

Use Node.js 20 or later, Python 3, Playwright and Chrome. Run these commands in the repository root. Both standalone pages are generated from source. [Offline tests](tests/README.md) use simulated library and upload responses.

```sh
npm ci
python3 -m pip install playwright
npm run build
npm test
```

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

Released under the [MIT License](LICENSE). Free to use, modify and redistribute, provided the original copyright notice is kept.

---

*Made with ❤️ by ZeroRaltal*
