/* Kiki Player — play MKV video where the browser can't open MKV (Safari on iPhone, iPad, Mac).
 *
 * The picture inside most MKVs is H.264 or HEVC, which Safari plays fine; only the MKV
 * wrapper is the problem. This repackages the video into MP4 pieces on the fly with
 * ffmpeg.wasm (`-c:v copy`: frames are copied, never re-encoded, so it is fast) and feeds
 * them to the <video> through Media Source Extensions (ManagedMediaSource on iPhone).
 *
 * Only a stretch around the playhead is prepared, so a 3-hour film starts in seconds,
 * seeking anywhere works, and memory stays small. The sound is handled separately
 * (KikiConvert extracts it into an audio file the <audio> element plays, which keeps
 * playing with the screen locked).
 */
(function (global) {
  'use strict';

  const MS = global.ManagedMediaSource || global.MediaSource;
  const MANAGED = !!global.ManagedMediaSource && MS === global.ManagedMediaSource;
  const AHEAD = 75;              // seconds to keep prepared ahead of the playhead
  const BEHIND = 30;             // seconds kept behind it (plain MediaSource only)
  const TARGET_BYTES = 10e6;     // aim for ~10 MB pieces
  const OUT = '/rx_out.mp4';

  const supported = () => !!MS;

  function hex2(n) { return n.toString(16).padStart(2, '0').toUpperCase(); }
  function findBox(bytes, name) {
    const a = name.charCodeAt(0), b = name.charCodeAt(1), c = name.charCodeAt(2), d = name.charCodeAt(3);
    for (let i = 4; i < bytes.length - 4; i++) {
      if (bytes[i] === a && bytes[i + 1] === b && bytes[i + 2] === c && bytes[i + 3] === d) return i + 4;
    }
    return -1;
  }
  // RFC 6381 codec string from the MP4 init segment.
  function codecString(bytes) {
    let p = findBox(bytes, 'avcC');
    if (p > 0) return 'avc1.' + hex2(bytes[p + 1]) + hex2(bytes[p + 2]) + hex2(bytes[p + 3]);
    p = findBox(bytes, 'hvcC');
    if (p > 0) {
      const b1 = bytes[p + 1];
      const space = ['', 'A', 'B', 'C'][b1 >> 6];
      const tier = (b1 >> 5) & 1 ? 'H' : 'L';
      const idc = b1 & 0x1f;
      let compat = ((bytes[p + 2] << 24) | (bytes[p + 3] << 16) | (bytes[p + 4] << 8) | bytes[p + 5]) >>> 0;
      let rev = 0;
      for (let i = 0; i < 32; i++) { rev = (rev << 1) | (compat & 1); compat >>>= 1; }
      const cons = Array.from(bytes.slice(p + 6, p + 12));
      while (cons.length && cons[cons.length - 1] === 0) cons.pop();
      return ['hvc1', space + idc, (rev >>> 0).toString(16).toUpperCase(), tier + bytes[p + 12]]
        .concat(cons.map(hex2)).join('.');
    }
    return null;
  }

  const CODEC_LABELS = { vp9: 'VP9', vp8: 'VP8', av1: 'AV1', mpeg4: 'MPEG-4 Part 2 (DivX/Xvid)', mpeg2video: 'MPEG-2', vc1: 'VC-1', msmpeg4v3: 'DivX 3' };

  /**
   * Prepare an MKV for playback in `video`.
   * opts: { start: seconds, onProgress({phase, fraction}) }
   * Resolves to { url, duration, codec, destroy() } once the first piece is ready;
   * set video.src = url. Rejects with a readable message when it can't work.
   */
  async function open(file, video, opts) {
    opts = opts || {};
    if (!MS) throw new Error('This browser can’t play MKV video.');
    const ff = await global.KikiConvert.createInstance(opts.onProgress);
    let destroyed = false;
    const dir = '/rx';
    const kill = () => { try { ff.terminate(); } catch (e) { /* ignore */ } };
    try {
      await ff.createDir(dir);
      await ff.mount('WORKERFS', { files: [file] }, dir);
    } catch (e) { kill(); throw new Error('Couldn’t read this file.'); }
    const input = `${dir}/${file.name}`;

    // What's inside?
    if (opts.onProgress) opts.onProgress({ phase: 'probing' });
    await ff.ffprobe(['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name:format=duration',
      '-of', 'json', input, '-o', '/rx_probe.json']);
    let info = null;
    try { info = JSON.parse(new TextDecoder().decode(await ff.readFile('/rx_probe.json'))); } catch (e) { /* ignore */ }
    const vcodec = info && info.streams && info.streams[0] && info.streams[0].codec_name;
    const duration = info && info.format ? parseFloat(info.format.duration) || 0 : 0;
    if (!vcodec) { kill(); throw new Error('This file has no video track Kiki can read.'); }
    if (!/^(h264|hevc)$/.test(vcodec)) {
      kill();
      throw new Error(`This video’s picture format (${CODEC_LABELS[vcodec] || vcodec}) can’t be played on this device.`);
    }
    const hevc = vcodec === 'hevc';
    let bps = duration > 0 ? file.size / duration : 1e6; // upper bound: the whole file's byte rate

    // Where a piece asked to start at `from` really starts: copying can only begin at a
    // keyframe, so ffmpeg starts at the keyframe at or before `from`. ffprobe finds it (~10 ms).
    async function keyframeAtOrBefore(from) {
      await ff.ffprobe(['-v', 'error', '-read_intervals', `${from.toFixed(3)}%+#1`, '-select_streams', 'v:0',
        '-show_entries', 'packet=pts_time', '-of', 'json', input, '-o', '/rx_kf.json']);
      try {
        const j = JSON.parse(new TextDecoder().decode(await ff.readFile('/rx_kf.json')));
        const t = parseFloat(j.packets[0].pts_time);
        if (isFinite(t)) return t;
      } catch (e) { /* ignore */ }
      return from;
    }

    // One piece: [from, to) of the video, copied into a fragmented MP4. The MP4 writer starts
    // its timestamps at 0, so the piece also says where it belongs on the film's timeline.
    async function piece(from, to) {
      const offset = await keyframeAtOrBefore(from);
      const args = ['-hide_banner', '-v', 'error', '-ss', from.toFixed(3), '-to', to.toFixed(3), '-i', input,
        '-map', '0:v:0', '-c:v', 'copy', '-an', '-sn', '-dn'];
      if (hevc) args.push('-tag:v', 'hvc1');
      args.push('-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', OUT);
      const code = await ff.exec(args);
      let data = null;
      try { data = await ff.readFile(OUT); } catch (e) { /* ignore */ }
      await ff.deleteFile(OUT).catch(() => {});
      if (code !== 0 || !data || !data.length) throw new Error('Couldn’t prepare this part of the video.');
      return { data, offset };
    }

    const start = Math.max(0, Math.min(opts.start || 0, Math.max(0, duration - 1)));
    if (opts.onProgress) opts.onProgress({ phase: 'preparing' });
    let first;
    try { first = await piece(start, Math.min(duration || Infinity, start + 6)); } catch (e) { kill(); throw e; }
    const codec = codecString(first.data);
    const mime = `video/mp4; codecs="${codec || (hevc ? 'hvc1' : 'avc1.640028')}"`;
    if (!MS.isTypeSupported(mime)) {
      kill();
      throw new Error(`This device can’t play this video’s picture format (${hevc ? 'HEVC' : 'H.264'}${codec ? ', ' + codec : ''}).`);
    }

    const ms = new MS();
    const url = URL.createObjectURL(ms);
    // iPhone only streams ManagedMediaSource when AirPlay isn't offered for the element.
    if (MANAGED) video.disableRemotePlayback = true;
    let sb = null;
    let busy = false;
    let pieceLen = 20;
    let reachedEnd = false;
    let timer = null;
    const pending = [first];

    const appendNow = (data) => new Promise((resolve, reject) => {
      if (data.offset != null) { sb.timestampOffset = data.offset; data = data.data; }
      const done = () => { sb.removeEventListener('updateend', done); sb.removeEventListener('error', fail); resolve(); };
      const fail = () => { sb.removeEventListener('updateend', done); sb.removeEventListener('error', fail); reject(new Error('append failed')); };
      sb.addEventListener('updateend', done);
      sb.addEventListener('error', fail);
      try { sb.appendBuffer(data); } catch (e) { sb.removeEventListener('updateend', done); sb.removeEventListener('error', fail); reject(e); }
    });
    const removeRange = (a, b) => new Promise((resolve) => {
      if (b - a < 0.5 || !sb || sb.updating) { resolve(); return; }
      const done = () => { sb.removeEventListener('updateend', done); resolve(); };
      sb.addEventListener('updateend', done);
      try { sb.remove(a, b); } catch (e) { sb.removeEventListener('updateend', done); resolve(); }
    });
    function rangeEndAt(t) {
      const b = sb.buffered;
      for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.25 && b.end(i) > t) return b.end(i);
      return null;
    }
    async function append(data) {
      if (ms.readyState === 'ended') { /* appending re-opens it */ }
      try { await appendNow(data); }
      catch (e) {
        if (e && e.name === 'QuotaExceededError') {
          const t = video.currentTime;
          await removeRange(0, Math.max(0, t - 5));
          await removeRange(t + AHEAD, Infinity);
          await appendNow(data);
        } else throw e;
      }
    }

    async function pump() {
      if (busy || destroyed || !sb || ms.readyState === 'closed') return;
      busy = true;
      try {
        if (pending.length) { await append(pending.shift()); }
        const t = video.currentTime;
        let from = rangeEndAt(t);
        if (from == null) { from = t; reachedEnd = false; }
        else if (from - t > AHEAD) return;
        if (duration && from >= duration - 0.05) reachedEnd = true;
        if (reachedEnd) {
          if (ms.readyState === 'open' && !sb.updating) { try { ms.endOfStream(); } catch (e) { /* ignore */ } }
          return;
        }
        // A piece of about TARGET_BYTES; short right after a jump so playback resumes quickly.
        let len = Math.max(4, Math.min(120, TARGET_BYTES / bps, pieceLen * 4));
        if (rangeEndAt(t) == null) len = Math.min(len, 8);
        const to = duration ? Math.min(duration, from + len) : from + len;
        const p = await piece(from, to);
        if (destroyed) return;
        bps = Math.max(bps * 0.5, Math.min(bps * 2, p.data.length / Math.max(1, to - p.offset)));
        await append(p);
        const end = rangeEndAt(Math.max(from - 0.25, 0)) || rangeEndAt(t);
        if (end == null || end < from + 0.1) {
          // The piece added nothing new (a keyframe interval longer than the piece, or the very end).
          if (to >= duration - 0.05) reachedEnd = true;
          else pieceLen = Math.min(600, len * 2);
        } else pieceLen = len;
        if (!MANAGED) {
          // Plain MediaSource: we manage memory ourselves.
          if (t - BEHIND > 1) await removeRange(0, t - BEHIND);
        }
      } catch (e) {
        if (!destroyed && opts.onError) opts.onError(e);
      } finally {
        busy = false;
        if (!destroyed) { clearTimeout(timer); timer = setTimeout(pump, 50); }
      }
    }

    ms.addEventListener('sourceopen', () => {
      if (destroyed || sb) return;
      try {
        if (duration) ms.duration = duration;
        sb = ms.addSourceBuffer(mime);
        sb.mode = 'segments';
      } catch (e) { if (opts.onError) opts.onError(e); return; }
      pump();
    });
    if (MANAGED) {
      ms.addEventListener('startstreaming', pump);
    }
    const onMediaEvent = () => { if (!busy) pump(); };
    for (const ev of ['seeking', 'timeupdate', 'waiting', 'playing']) video.addEventListener(ev, onMediaEvent);
    const tick = setInterval(onMediaEvent, 1000);

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      clearInterval(tick);
      clearTimeout(timer);
      for (const ev of ['seeking', 'timeupdate', 'waiting', 'playing']) video.removeEventListener(ev, onMediaEvent);
      kill();
      try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) { /* ignore */ }
      URL.revokeObjectURL(url);
      if (MANAGED) video.disableRemotePlayback = false;
    }

    return { url, duration, codec, mime, destroy };
  }

  global.KikiRemux = { open, supported, codecString };
})(window);
