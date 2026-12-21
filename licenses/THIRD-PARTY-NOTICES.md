# Editor's Cat: third-party software

Editor's Cat is built on other people's very good work. Here is what ships inside it, and under which terms.

## FFmpeg and FFprobe (separate programs, GPL v3 or later)

Editor's Cat runs `ffmpeg` and `ffprobe` as separate programs: it starts them and talks to them over the command
line, and does not link to them. They are included in the download unchanged, under the GNU General Public License
version 3 or later (FFmpeg's `--enable-gpl --enable-version3` licensing). Full text: `GPL-3.0.txt`. FFmpeg's own notes:
`FFmpeg-LICENSE.md`.

| Platform | Build | Version |
| --- | --- | --- |
| macOS (arm64) | Martin Riedl, ffmpeg.martin-riedl.de | FFmpeg 9.1 |
| Windows (x64) | Gyan Doshi, gyan.dev (via ffmpeg-static b6.1.1) | FFmpeg 6.1.1 |

**Source code.** The complete corresponding source for these binaries (FFmpeg plus the libraries they were built with,
such as x264 and x265) is attached to every Editor's Cat release on GitHub as `ffmpeg-source-<version>.tar.xz`, and
can also be requested at the address on the project page for at least three years after the release. FFmpeg's home:
https://ffmpeg.org.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

## Electron (MIT) and Chromium (various open-source licences)

`LICENSE.electron.txt` and `LICENSES.chromium.html`, next to the app's resources.

## React, React DOM, Scheduler (MIT)

Copyright (c) Meta Platforms, Inc. and affiliates. Full text: `React-MIT.txt`.

## ffmpeg-static, ffprobe-static (packaging only)

ffmpeg-static is GPL-3.0-or-later and ffprobe-static is MIT. Only their binaries are used; see FFmpeg above.

## Codecs and patents

Some formats Editor's Cat can encode (H.264, HEVC, AAC) are covered by patents in some countries. Editor's Cat is
free software made by editors; it does not grant any patent licence. If you deliver commercial work in those
formats, your usual broadcaster or platform rules apply, as with any other encoder.
