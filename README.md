# Kiki Player

A podcast-style player for **local** audio and video files: audiobooks, podcasts and long films.
Plain HTML/CSS/JS with no build step and no dependencies. Files never leave the device.

## Features

- **Resume anywhere.** Position, speed and subtitle choice are saved per file (by name + size). An optional rewind of a few seconds applies when you come back.
- **Chapters.** Read straight from the file: MP3 ID3 `CHAP`, M4B/M4A/MP4 QuickTime chapter tracks and Nero `chpl`. You can also import or paste a chapter list (timestamps like `1:02:30 Title`, WebVTT, ffmetadata, Podcasting 2.0 JSON, OGM `CHAPTER01=`). Chapters show up as segments on the scrubber, with prev/next buttons and time left in the chapter.
- **Speed** from 0.5× to 3× with pitch preserved, saved per file.
- **Subtitles (video only):** `.srt`, `.vtt`, `.ass/.ssa`, with timing offset and size. Legacy encodings (Hebrew windows-1255, Arabic, Cyrillic…) are detected automatically. Picking a video together with its `.srt` attaches the subtitles. Subtitles are saved per file.
- **Full screen (video only)** uses the browser's real full screen (like YouTube), with its own auto-hiding controls. Double-click the video to toggle it. iPhone has no page full screen, so videos open in Safari's native player there, which still shows subtitles.
- **MKV/MP4 with Dolby or DTS audio.** Browsers can't decode AC-3, E-AC-3, DTS or TrueHD, so these films would play silently. Kiki detects this and offers **Fix audio**:
  - It converts the soundtrack to stereo AAC on the device, at about 50× real time (a 2-hour film takes a few minutes), and extracts embedded text subtitles in the same pass.
  - The result is saved, so it only happens once per file.
  - It uses [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). The ~31 MB engine is downloaded from jsDelivr on first use and then cached. Your file is never uploaded.
- **MKV chapters, title and cover art** are read from the file. Embedded text subtitles can be extracted from the Subtitles panel.
- **Background playback.** Lock-screen / notification controls go through the Media Session API (artwork, chapter title, seek, ±skip or chapter buttons). On phones, a playing video switches to an audio stream when the screen locks or the tab is hidden, then switches back when you return. Picture-in-Picture is also available.
- **Library** with progress and cover art (embedded, or a captured video frame).
  - *Remember files on this device* (on by default on phones) stores a private copy in IndexedDB as soon as you pick a file, so it reopens from the library with one tap. On iOS this is the only way, because web pages can't reopen files on their own. Removing an item from the library deletes its copy. Add the app to the Home Screen so iOS doesn't clear the copies after a week without use.
  - On desktop Chrome/Edge, files reopen through the File System Access API without being copied.
- Queue: pick several files (for example, an audiobook split into parts) and they're lined up in order. Opening or switching files never starts playback by itself; press Play.
- **Podcasts** from the Apple Podcasts directory: search, open a show, **Follow** it. New episodes land in the **Inbox** (with a badge) and stream straight from the podcast's server, with the same resume, speed and lock-screen controls as files. No account or server is involved: Apple's public Search/Lookup APIs are called from the browser and follows are stored on the device. Web apps can't run in the background on iPhone, so new episodes are checked whenever Kiki is opened or brought back to the front (and every 30 minutes while open), not pushed as notifications.
- **RSS feeds:** paste a feed link into the Podcasts search box (or use *Add an RSS feed*), including private feeds. Feeds are read directly by the browser, never through a third-party proxy. Most hosts allow that (Megaphone, Simplecast, Anchor, Libsyn, Buzzsprout, Omny, Art19…); a few (Acast, NPR, Spreaker) block it, and Kiki says so.
- Installable PWA that works offline, with drag & drop and keyboard shortcuts.

## Running it

It must be served over **https** (or `localhost`) for the service worker, install and lock-screen features:

```sh
python3 -m http.server 8000    # then open http://localhost:8000
```

To use it on a phone, host the folder on any static host (GitHub Pages, Netlify, Cloudflare Pages…), open it, and use *Add to Home Screen* to install it.

Opening `index.html` straight from disk also works for basic playback.

## Platform notes

- **iOS Safari:** audio keeps playing with the screen locked. Safari pauses inline *video* in the background. Kiki tries to hand the video over to an audio stream automatically. If iOS refuses on a given version, use Picture-in-Picture.
- **iOS** shows either ±skip or previous/next buttons on the lock screen, not both. Choose which in Settings.
- **Formats** depend on the browser. Chrome, Edge and Firefox play MKV video (H.264/VP9/AV1), and Kiki fixes unsupported audio. Safari (iPhone, iPad, Mac) can't open MKV itself, so Kiki repackages the video on the fly (H.264 or HEVC, frames copied, not re-encoded) and extracts the sound, all on the device. The first time this needs the 31 MB converter download. HEVC video plays only where the device supports it.
- **Fix audio** needs the app served over http(s), not opened as a local file.
- If full screen shows a message instead of going full screen, the page is inside a frame (for example, an editor preview). Open it in its own tab.
