<p align="center">
  <a href="docs/media/tour.mp4"><img src="docs/media/tour-poster.jpg" alt="Editor's Cat: play the 30-second tour" width="880"></a>
</p>

<h3 align="center">The open-source community video editor. By editors, for editors.</h3>

<p align="center">
  <a href="https://github.com/editors-cat/editors-cat/releases/latest">Download (beta)</a> ·
  <a href="https://github.com/editors-cat/editors-cat/discussions">Community</a> ·
  <a href="https://github.com/editors-cat/editors-cat/issues/new?labels=bug">Report a bug</a> ·
  <a href="https://editorscat.com">editorscat.com</a>
</p>

<p align="center">
  <img alt="Licence: GPL-3.0" src="https://img.shields.io/badge/licence-GPL--3.0-c4161c">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-beta-161418">
  <img alt="Windows: soon" src="https://img.shields.io/badge/Windows-soon-8a8580">
</p>

---

Editor's Cat is a small, fast timeline editor for the cut you need by five o'clock. Drop the footage in, cut it,
put a title on it, export it at the right loudness, go home.

It runs on your machine and saves to your drive. There's no account and no cloud, and it makes no network
calls unless you click *Check for updates*. It was built by people who edit for a living, so it knows what the
job is actually like: the client over your shoulder, the mixer who wants handles, the hours nobody believes.

> **Public beta.** Version 0.1 for Mac (Apple Silicon) is out for everyone:
> [download it here](https://github.com/editors-cat/editors-cat/releases/latest). Windows is coming once it has been
> tested properly. Found a bug? [Tell us](https://github.com/editors-cat/editors-cat/issues/new?labels=bug).

## Contents

- [The editor](#the-editor)
- [Source monitor](#source-monitor)
- [Titles and subtitles](#titles-and-subtitles)
- [Blur and pixelate masks](#blur-and-pixelate-masks)
- [Colour and LUTs](#colour-and-luts)
- [Transitions](#transitions)
- [Export](#export)
- [AAF for the mix](#aaf-for-the-mix)
- [Fake Cut](#fake-cut)
- [The Motivator](#the-motivator)
- [The start screen, and the cat](#the-start-screen-and-the-cat)
- [The quiet bits](#the-quiet-bits)
- [Keyboard](#keyboard)
- [Build from source](#build-from-source)
- [Contributing](#contributing)
- [Licence](#licence)

## The editor

![The Editor's Cat editor: media bin, preview, inspector and a timeline with titles, video and linked audio](docs/media/editor.jpg)

Media on the left, picture in the middle, the Inspector on the right, the timeline underneath. Video 1 is
magnetic, so clips close up behind you. A video's sound sits on the audio track, linked, and a red **+3** tells
you when picture and sound have drifted out of sync. Split on **S**, shuttle on **J K L**, trim at the cut:
roll from the middle of it (red, nothing else moves) or ripple just beside it (yellow, everything after moves
along). Turn on Sync lock to keep every track in step.

Drop in ProRes, DNxHD, MXF, MKV and the rest. Anything the preview can't play gets a light proxy in the
background, and the export always goes back to your originals.

## Source monitor

![Source monitor with In and Out marks on a clip](docs/media/source-monitor.jpg)

Double-click a clip in the bin to open it in the source monitor. Mark **I** and **O** and drag the picture to
the timeline, and only that part goes in. Drop it to overwrite, or hold **⌘** to insert and push the rest
aside.

## Titles and subtitles

![Title selected in the preview with the text inspector open](docs/media/titles.jpg)

Titles with font, size, colour, outline, box, shadow and fades, moved and sized right in the preview.
Subtitles come in from **SRT** or **VTT**, and *Apply style to all* fixes forty of them in one click. Safe-area
guides are in the project settings.

## Blur and pixelate masks

![Pixelate mask drawn as an ellipse over the picture, with its floating toolbar](docs/media/blur-mask.jpg)

Press **B**, draw a rectangle, an ellipse or a freehand shape, and choose blur or pixelate. Several shapes,
feather and invert are all there, and the controls float right above the picture. **Track** follows a moving
face or number plate for you. FFmpeg only blurs inside the mask, and only while it's on screen, so it doesn't
slow the export down.

## Colour and LUTs

![Colour section of the inspector with a Teal & Orange LUT, presets and sliders](docs/media/colour.jpg)

Load `.cube` LUTs per clip or over the whole timeline, set how strong they are, then use the brightness,
contrast, saturation and vignette sliders. B&W, Vivid, Film and Fade presets are one click away, and so are film
grain and whole-clip blur or pixelate. Used a LUT only to judge log footage? Untick it at export.

## Transitions

![Signal Loss transition mid-way between two shots, with its inspector](docs/media/signal-loss.jpg)

Dissolves sit on the cut and use the spare frames past it, so the edit itself never moves. Slide them, stretch
them, line them up on the cut, or fade from and to black at the edges. And there's **Signal Loss**: the
picture tears sideways and splits its colour like a dying tape deck before the next shot arrives. Use sparingly.
Or don't.

## Export

![Export dialog with codec, resolution, quality, GPU encoder and loudness presets](docs/media/export.jpg)

H.264, HEVC or ProRes, on the GPU when there is one: Apple VideoToolbox, NVIDIA NVENC, Intel QSV or AMD AMF, with
an automatic fall-back to x264/x265. Loudness presets at −14, −12, −16 or −23 LUFS normalise the mix, and a
limiter only catches the peaks. Export the whole timeline or just In to Out. If nothing needs re-encoding,
clips are joined losslessly, which takes seconds and costs no quality.

## AAF for the mix

![Export dialog set to AAF for the mix, with handle lengths](docs/media/aaf.jpg)

Send the sound to Pro Tools as an AAF, with handles on every clip: none, 1, 2, 5 or 10 seconds, or a different
length per clip in the Inspector. The media is embedded as WAV, so it's one file that opens in Pro Tools
(Import Session Data) or Media Composer. Your mixer will finally like you.

## Fake Cut

![Fake Cut building a trailer on its own timeline while the cat reports progress](docs/media/fake-cut.jpg)

Client looking over your shoulder? Click the cat and it edits a trailer on its own timeline. It finds the beat,
hunts for a reaction, trims the tail and puts a title on it while you finish your coffee. There are five
styles: Trailer, Documentary, Music video, Hip hop montage and Fight Club. It never touches your real
timeline, and the work report leaves it out unless you tick the box. We're punk, not crooks.

## The Motivator

![The Motivator tab: money, hourly rate, budget, work report and awards](docs/media/motivator.jpg)

A tab that counts what you'd otherwise lie to yourself about: a daily goal ring, 25-minute sprints, cuts, edits
and hours per project, and the cut's length against the length you promised. Put in your rate and budget and it
shows your real hourly rate, live. One click turns it all into a clean PDF work report for the producer, with
time by day, cuts, exports, the deadline and billing if you want it. There are 32 awards, and some of them are
cheeky.

**Editor's Health** nudges you out of the chair every 30, 45, 60 or 90 minutes. Two minutes away from the desk
resets the clock.

## The start screen, and the cat

![Start screen with new project presets, recent projects and the pixel cat](docs/media/start-screen.jpg)

New projects in one click: 16:9, 9:16, square, 4:5, 4:3 or scope, at the resolution and frame rate you need,
saved straight into your projects folder. Every launch opens with a short pixel-art sketch about the job:
render bars stuck at 99%, the one black frame, `final_FINAL_v2.mov`. The cat also walks along your timeline
while you work. It never touches anything. Turn it off in Settings if you're a dog person.

## The quiet bits

- **Autosave.** Projects save themselves while you work. Crash, power cut, cat on keyboard: restore the
  autosave and carry on.
- **Proxies and cache** live wherever your fast drive is, and one button clears what you no longer need.
- **A meter that doesn't lie,** with real levels while you play.
- **Several timelines** in one project, markers, multi-select, copy and paste, undo and redo.
- **Skins**, for when the grey gets to you.
- **What you see is what you get.** Titles, graphics and masks are drawn by the same code in the preview and in
  the export.

## Keyboard

| Key | Does |
| --- | --- |
| `Space` | Play / pause |
| `J` `K` `L` | Shuttle (press again to go faster) |
| `S` | Split at the playhead |
| `T` | New title |
| `B` | New blur |
| `I` / `O` | Mark In / Out, `⌥X` clears |
| `←` `→` | One frame (`⇧` for one second) |
| `C` / `V` | Cut tool / select tool |
| `⌫` | Delete and close the gap |
| `⌘A` | Select all |
| `⌘D` | Duplicate |
| `⌘` + scroll | Zoom the timeline |
| `⌘E` | Export |

## Build from source

You need Node.js 22 or newer.

```bash
npm install
npm run dev
```

To build an installer:

```bash
npm run dist:mac   # .dmg, on a Mac
npm run dist:win   # .exe installer, on Windows
```

`npm install` downloads the FFmpeg binary for the system you're on, so build the Windows installer on Windows,
or use the GitHub Actions workflow in `.github/workflows/build.yml`. It runs by hand or on a `v*` tag and
builds both.

Under the hood it's Electron, React and TypeScript. The preview is composed live on a canvas from the original
files, and FFmpeg does the export.

## Contributing

Bug reports, fixes, translations and stubborn opinions about trim behaviour are all welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md). There's no contributor agreement: code comes in under the GPL, you keep
your copyright, and a `Signed-off-by` line on each commit ([DCO](https://developercertificate.org/)) is all
the paperwork.

## Supporting Editor's Cat

There's one Editor's Cat, open source and the same for everyone. No Pro edition, no paid tier of the app.
It runs on support: chip in once or become a monthly supporter on [Ko-fi](https://ko-fi.com/editorscat).
Support is not a software subscription. The money goes into making the app better: Apple signing and
notarisation so it installs without warnings, a signed Windows build, test machines, and the time to build
what editors vote for.

**Fund the Cut.** What gets built next is decided by editors. Everyone gets three free votes on the ballot at
[editorscat.com](https://editorscat.com/#ballot), funded or not.

## Licence

Editor's Cat is free software under the **GNU General Public License v3** (`GPL-3.0-only`). The full text is in
[LICENSE](LICENSE).

Editor's Cat runs `ffmpeg` and `ffprobe` as separate programs and doesn't link them, so they're only bundled
with it. The packages contain redistributable GPL builds without `--enable-nonfree`. Their licences are in
[`licenses/`](licenses), and the FFmpeg source comes with every release.

---

<p align="center"><b>Editor's Cat</b><br>Made with love by editors, for editors. Two frames tighter.</p>
