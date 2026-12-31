# OmarDM

**Publisher: MD Omar Faruque**


**OmarDM v2.0.0** — professional Windows download manager by **Omar Faruque**.

## Features
- **Multi-thread segmented downloading** — default 32 connections per file, up to 64, each segment shown as its own bar
- **Pause / Resume** — every segment keeps its place, even after closing the app; resume validates ETag/file size and restarts cleanly if the remote file changed instead of stitching two files together
- **Priority queue** — high / normal / low priority, max simultaneous downloads (default 3)
- **Scheduler** — start a download at a chosen date/time, plus an optional daily download window (pause outside it, resume inside it)
- **Checksum verification** — SHA-256 (or SHA-1/MD5) computed after download; paste an expected digest and OmarDM flags a mismatch as an error. Verify any completed file on demand
- **Categories** — Video / Audio / Documents / Compressed / Programs / Images / Other, optional category folders, and your own extension rules (e.g. `srt=Documents`)
- **Batch add** — paste many URLs at once; duplicate detection (flag or skip); export history to CSV
- **Speed limits** — per-download and global; live speed, ETA and speed graph
- **Logs** — rotating log file with an in-app viewer (Logs button)
- **System tray**, clipboard watcher, drag & drop links, search, sort, bulk select (pause/resume/remove), desktop notifications, start-with-Windows option, dark/light theme
- **Browser extension** (`extension/` folder) — right-click any link → "Download with OmarDM". The localhost bridge only accepts requests from the extension and YouTube pages, not arbitrary websites
- **YouTube mini toolbar** — an "OmarDM" pill floats on the YouTube player; pick any resolution the video has (144p up to 8K / 12K / 16K when available) or audio only. Prefetched and cached, so the menu opens instantly. Powered by bundled `yt-dlp.exe` + `ffmpeg.exe`; YouTube downloads also queue, schedule and checksum-verify. Pause/resume via yt-dlp `--continue`
- **Updates, honestly** — Settings → About & updates can update **yt-dlp** for real from the official GitHub releases, SHA-256 verified before install. OmarDM itself has no auto-update server yet; install a new version by running the new Setup (settings and downloads are kept)

## Install
Run `OmarDM-Setup-2.0.0.exe`. It is unsigned, so SmartScreen may show
**More info → Run anyway**. Installs per-user, no admin needed.
Downloads go to `Downloads\OmarDM` by default (changeable in Settings).
Upgrading from v1.x keeps your settings and download list.

## Browser extension + YouTube toolbar (optional)
Easiest: open OmarDM → click **Extension** → **Open extension folder**,
then Chrome/Edge → Extensions → Developer mode → Load unpacked →
choose that `extension` folder. A standalone `OmarDM-Extension-2.0.0.zip`
is also provided (unzip first, then Load unpacked on the folder inside),
and a copy of the zip sits in the OmarDM install folder.
Then open any YouTube video — the OmarDM pill sits at the top-right
of the player (top-left on Shorts). Click it → quality list with sizes →
click a quality and the download starts in OmarDM. Right-click on a
YouTube page also downloads best quality directly.
(OmarDM must be running; it listens on 127.0.0.1:47821.)
If you installed an older extension before, remove it and load the new
folder again.

## v2.0.0 notes
- Premium professional UI: deep navy + gold, no rainbow effects; light theme in Settings
- Scheduler (per-download + daily window), priority queue, bulk actions, sort
- Checksum compute/verify (SHA-256/SHA-1/MD5), expected-digest checking
- Resume robustness: ETag/size validation, sidecar resume metadata, disk-space preflight, gzip handling, bounded retries with Retry-After
- Bug fixes: pause during probing no longer starts the download, resume/remove races on the same file, malformed `%` in filenames crashing, YouTube downloads running unlimited in parallel, bridge callable by any website
- Validated settings, atomic saves with backup recovery, rotating logs, CSV history export
- Real yt-dlp updater (official releases, SHA-256 verified); no fake app auto-update

## v2.5.0 notes — 8K PC-playable format selection
Built for Omar's PC (Ryzen 5 PRO 4650G + Radeon RX 5500 8GB + 32GB RAM).
Neither GPU hardware-decodes 8K (4K H.264/H.265/VP9 ceiling, no AV1
hardware decode), so 8K always plays by CPU software decode. When a
video has 8K, the format list now puts **"4320p (8K) PC Playable"**
first and **Best quality** follows it: same 8K resolution, fps 30 or
below preferred over 60, H.264 first then H.265, then VP9, then AV1,
and the highest bitrate inside that tier so per-frame quality stays
close to the source. The plain entries still offer 8K60 / 12K / 16K
untouched, and 4K-and-below videos are unchanged.
## v2.6.0 notes — 8K re-encode to playable 8K30
When a site offers only 8K60 AV1/VP9 (typical YouTube), the PC /
Best quality pick now downloads the highest-bitrate 8K source and
**re-encodes it with the bundled ffmpeg** to the same 8K resolution
at 30fps H.264 (libx264 veryfast, CRF 17; 10-bit/HDR sources become
H.265 Main10 CRF 18), audio copied or AAC 320k, then verifies the
output really is 8K <=30fps H.264/H.265 and replaces the source.
The list labels it **"PC Reencode · 60fps AV1 → 30fps H.264"** and
OmarDM shows re-encode progress/ETA; Pause keeps the source and
Resume retries the re-encode, not the download. An explicit plain
8K60 format pick stays untouched. Honest limits: 8K encode is CPU
work (AMF encode tops out at 4K), so a few-minute 8K60 song can
take several minutes to re-encode, and the H.264 file is usually
larger than the AV1 source. Even 8K30 H.264/H.265 is CPU decode,
so smooth playback is likely, not guaranteed; MPC-HC, PotPlayer
or mpv handle it best.

## YouTube quality note
**ffmpeg is bundled** so Best quality / 1080p+ merging works on any PC.
Many YouTube videos have no single-file format at all; the format
selector falls back bv*+ba -> bestvideo+bestaudio -> best, with one
broad retry. Audio-only saves M4A.

## YouTube Terms of Service — plainly
YouTube's Terms of Service do **not** allow downloading videos except
where YouTube itself provides a download feature, or for content you
own / have a licence for / Creative Commons content. OmarDM is a
general-purpose tool like IDM; using it to download other people's
YouTube videos breaks YouTube's ToS and may break copyright law.
Use it only for content you have the right to download.

## Develop
```
npm install
npm test     # youtube + segmented engine + v2 feature tests
npm start    # run the app
npm run dist # build win-unpacked, then makensis installer-2.0.0.nsi
```

## Honest limits
- Servers that don't support Range requests download single-connection; resume restarts on those.
- No browser download auto-capture without the extension above.
- Age-restricted / private / members-only YouTube videos cannot be fetched.
- No OmarDM auto-update server yet (yt-dlp updates in-app; OmarDM updates via a new Setup).
- Installer is unsigned (SmartScreen: More info → Run anyway).

## v2.1.0
- Fixed Open/Folder: real file is resolved on disk (relative/merged paths), errors are shown, folder always opens.
- Any website: non-file links go through yt-dlp's extractors (incl. generic, HLS/DASH); unsupported pages fall back to direct download. Optional browser cookies in Settings for login-required sites.
- Extension: IDM-style mini toolbar on videos on any website + right-click media download. Reload the extension after updating.

## v2.7.0 notes — OmarWeb browser
OmarDM now includes **OmarWeb**, a built-in Chromium browser: tabs,
address/search bar, back/forward/reload/home, bookmarks, history,
find-in-page, zoom, context menu, keyboard shortcuts, persistent
login session, and download interception. File downloads and
“Download media” go straight into OmarDM's high-priority,
unlimited-speed download engine. Publisher: MD Omar Faruque.

## v2.8.0 notes — OmarWeb fancy separate section
OmarWeb is now its own fancy jhakanaka section, separate from
Downloads: a premium section switcher (Downloads / OmarWeb), aurora
glass hero with quick-launch chips (YouTube, Google, Facebook,
GitHub, Wikipedia), live tab/bookmark pills, glass tab chrome,
glowing secure address bar, animated loading progress, and a
shining Download-media button. Downloads controls hide while
OmarWeb owns the stage. Publisher: MD Omar Faruque.

## v2.8.1 notes — update check HTTP 403 fix

- Update check no longer depends on the rate-limited GitHub API (60 unauthenticated calls/hour per IP, answered with HTTP 403): it reads the `/releases/latest` redirect tag and builds the fixed asset URLs.
- Every GitHub request sends an explicit `User-Agent: OmarDM/<version> (+https://github.com/OmarFn/omardm)`; the API fallback also sends `Accept: application/vnd.github+json` and `X-GitHub-Api-Version`.
- A 403 now shows GitHub's own message / rate-limit reset time instead of a bare status code.


## v2.8.6
- **Black bar crop fixed for dark scenes** (cropdetect `limit=16`, `mode=black`, per-frame voting, 10 sample points — dark-blue stage videos no longer report "no bars") and **fastest-path first**: instant container-metadata crop (MP4 `clap` / MKV PixelCrop, no re-encode, no quality loss), then GPU `hevc_amf` encode up to 4K, CPU `libx265` only as last resort. Press **Crop black bars** again on a metadata-cropped file for a permanent re-encode crop.

## v2.8.5
- **Black bar crop is ON by default** (existing installs are migrated on once; turning it off in Settings sticks). Completed video rows also get a **Crop black bars** button to crop an already-downloaded file in place. Every video row always shows the crop outcome — cropped, no black bars, or skipped with the reason — never silent.

## v2.8.4
- **Black bar crop (auto)** in Settings: after download, OmarDM samples frames with ffmpeg `cropdetect`; if letterbox/pillarbox bars are consistently present it crops them and re-encodes **H.265 CRF 22** (resolution minus bars, audio copy/AAC, estimated size, progress + pause/cancel). Works for 8K Original downloads too — cropping implies re-encode and is labelled as such. If no bars are detected the original file is kept untouched and the row says so.

## v2.8.3
- 8K downloads offer both **8K Original** (source as-is, no re-encode) and **8K Re-encode (PC playable)** in the format/toolbar menu.
- Re-encode now uses **H.265/HEVC libx265 CRF 22** with a source-bitrate cap (target size at or below original; H.264 CRF17 grew files ~3x). Same 8K resolution, 30fps cap, audio copy/AAC, progress + pause/cancel. RX 5500 GPU HEVC encode maxes at 4K, so 8K re-encode is CPU libx265 and the UI says so.
