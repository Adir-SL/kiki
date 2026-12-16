/* Kiki Player — in-browser audio conversion with ffmpeg.wasm.
 *
 * Browsers can't decode the Dolby (AC-3 / E-AC-3), DTS and TrueHD audio found in most
 * film MKVs, so the video plays silently. This extracts the audio track to a stereo Opus
 * AAC stream that plays everywhere, and pulls out embedded text subtitles in the same pass.
 * (AAC rather than Opus: the libopus encoder in this ffmpeg.wasm build crashes.)
 *
 * The file is read straight from disk through WORKERFS (never loaded into memory whole),
 * so multi-GB films are fine. The ffmpeg core (~31 MB) is downloaded on first use only,
 * then cached. Nothing is uploaded anywhere.
 */
(function (global) {
  'use strict';

  const CORE_VERSION = '0.12.10';
  const CDN = `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/esm/`;
  const CORE_SIZE_ESTIMATE = 32.4e6;
  const TEXT_SUB_CODECS = /^(subrip|srt|ass|ssa|webvtt|mov_text|text)$/i;

  let ff = null;
  let loading = null;
  let busy = false;
  let seq = 0;

  async function fetchToBlobURL(url, type, onBytes) {
    let cache = null;
    try { cache = await caches.open('kiki-ffmpeg-' + CORE_VERSION); } catch (e) { /* no Cache Storage */ }
    if (cache) {
      const hit = await cache.match(url);
      if (hit) {
        const b = await hit.blob();
        if (onBytes) onBytes(b.size);
        return URL.createObjectURL(new Blob([b], { type }));
      }
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn’t download the converter (HTTP ${res.status}).`);
    let blob;
    if (res.body && onBytes) {
      const reader = res.body.getReader();
      const chunks = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        onBytes(got);
      }
      blob = new Blob(chunks, { type });
    } else {
      blob = new Blob([await res.blob()], { type });
    }
    if (cache) cache.put(url, new Response(blob, { headers: { 'Content-Type': type } })).catch(() => {});
    return URL.createObjectURL(blob);
  }

  async function isCached() {
    try {
      const cache = await caches.open('kiki-ffmpeg-' + CORE_VERSION);
      return !!(await cache.match(CDN + 'ffmpeg-core.wasm'));
    } catch (e) { return false; }
  }

  // A new, separate ffmpeg instance (own worker). Used by load() here and by KikiRemux,
  // so repackaging video can run while the audio is being converted.
  let coreURLs = null;
  async function createInstance(onProgress) {
    if (!/^https?:$/.test(location.protocol)) {
      throw new Error('The converter needs the app to be served over http(s), not opened as a local file.');
    }
    const mod = await import(new URL('vendor/ffmpeg/index.js', document.baseURI).href);
    if (!coreURLs) {
      const got = { js: 0, wasm: 0 };
      const report = () => onProgress && onProgress({
        phase: 'download',
        fraction: Math.min(1, (got.js + got.wasm) / CORE_SIZE_ESTIMATE),
      });
      coreURLs = Promise.all([
        fetchToBlobURL(CDN + 'ffmpeg-core.js', 'text/javascript', (n) => { got.js = n; report(); }),
        fetchToBlobURL(CDN + 'ffmpeg-core.wasm', 'application/wasm', (n) => { got.wasm = n; report(); }),
      ]);
      coreURLs.catch(() => { coreURLs = null; });
    }
    const [coreURL, wasmURL] = await coreURLs;
    if (onProgress) onProgress({ phase: 'starting' });
    const inst = new mod.FFmpeg();
    await inst.load({ coreURL, wasmURL });
    return inst;
  }

  async function load(onProgress) {
    if (ff) return ff;
    if (loading) return loading;
    loading = createInstance(onProgress).then((inst) => { ff = inst; return inst; });
    try { return await loading; } finally { loading = null; }
  }

  async function run(args, onLog) {
    const logs = [];
    const handler = ({ message }) => { logs.push(message); if (onLog) onLog(message); };
    ff.on('log', handler);
    try {
      const code = await ff.exec(args);
      return { code, logs };
    } finally {
      ff.off('log', handler);
    }
  }

  async function withInput(file, fn) {
    const dir = '/in' + (++seq);
    await ff.createDir(dir);
    await ff.mount('WORKERFS', { files: [file] }, dir);
    try {
      return await fn(`${dir}/${file.name}`);
    } finally {
      try { await ff.unmount(dir); } catch (e) { /* ignore */ }
      try { await ff.deleteDir(dir); } catch (e) { /* ignore */ }
    }
  }

  // ffprobe → JSON (a plain `ffmpeg -i` probe exits with an error, which corrupts the wasm instance).
  async function probe(input) {
    await ff.ffprobe(['-v', 'error', '-show_entries',
      'stream=index,codec_type,codec_name,channels:stream_tags=language,title:stream_disposition=default',
      '-of', 'json', input, '-o', '/probe.json']);
    let json = null;
    try { json = JSON.parse(new TextDecoder().decode(await ff.readFile('/probe.json'))); } catch (e) { /* ignore */ }
    await ff.deleteFile('/probe.json').catch(() => {});
    if (!json || !json.streams) throw new Error('The converter couldn’t read this file.');
    return json.streams.map((st) => ({
      index: st.index,
      type: st.codec_type,
      codec: st.codec_name || '',
      channels: st.channels || 0,
      lang: (st.tags && st.tags.language) || '',
      title: (st.tags && st.tags.title) || '',
      isDefault: !!(st.disposition && st.disposition.default),
    }));
  }

  async function readAndDelete(path) {
    try {
      const data = await ff.readFile(path);
      await ff.deleteFile(path).catch(() => {});
      return data;
    } catch (e) { return null; }
  }

  /**
   * Convert a file's audio track (and extract text subtitles).
   * opts: { audioIndex, audio: bool, subs: bool, duration, onProgress({phase, fraction, speed}) }
   * returns { audio: Blob|null, subs: [{name, text}], streams }
   */
  async function convert(file, opts) {
    opts = opts || {};
    if (busy) throw new Error('A conversion is already running.');
    busy = true;
    const onProgress = opts.onProgress || (() => {});
    try {
      await load(onProgress);
      return await withInput(file, async (input) => {
        onProgress({ phase: 'probing' });
        const streams = await probe(input);
        const audios = streams.filter((s) => s.type === 'audio');
        const subStreams = streams.filter((s) => s.type === 'subtitle').map((s, j) => Object.assign({ j }, s));
        const textSubs = subStreams.filter((s) => TEXT_SUB_CODECS.test(s.codec));
        const wantAudio = opts.audio !== false;
        if (wantAudio && !audios.length) throw new Error('This file has no audio track.');
        if (!wantAudio && !textSubs.length) {
          throw new Error(subStreams.length ? 'The embedded subtitles are images (PGS/VobSub), which can’t be converted to text.' : 'No embedded subtitles found.');
        }
        const ai = Math.max(0, Math.min(audios.length - 1, opts.audioIndex || 0));

        const dur = opts.duration || 0;
        const onProg = ({ progress, time }) => {
          // `time` is the output position in microseconds.
          let f = dur && time > 0 ? time / 1e6 / dur : progress;
          if (!isFinite(f) || f < 0) return;
          onProgress({ phase: 'converting', fraction: Math.min(1, f) });
        };

        const args = ['-hide_banner', '-i', input];
        // Stereo (or mono) AAC is copied as-is: seconds instead of minutes. Everything else is
        // converted to stereo AAC (surround copies would be large to hold in memory on a phone).
        const copyAudio = wantAudio && /^aac$/i.test(audios[ai].codec) && audios[ai].channels > 0 && audios[ai].channels <= 2;
        if (wantAudio) {
          args.push('-map', `0:a:${ai}`);
          if (copyAudio) args.push('-c:a', 'copy');
          else args.push('-ac', '2', '-c:a', 'aac', '-b:a', '160k');
          args.push('/out_a.m4a');
        }
        if (opts.subs !== false) {
          for (const s of textSubs) args.push('-map', `0:s:${s.j}`, '-c:s', 'srt', `/out_s${s.j}.srt`);
        }

        onProgress({ phase: 'converting', fraction: 0 });
        ff.on('progress', onProg);
        let code;
        try { ({ code } = await run(args)); } finally { ff.off('progress', onProg); }
        if (code !== 0) throw new Error('The converter couldn’t read this file.');
        const audioPath = '/out_a.m4a';
        const audioType = 'audio/mp4';

        let audio = null;
        if (wantAudio) {
          const data = await readAndDelete(audioPath);
          if (!data || !data.length) throw new Error('The converter produced no audio.');
          audio = new Blob([data.buffer], { type: audioType });
        }
        const subs = [];
        if (opts.subs !== false) {
          const base = file.name.replace(/\.[^.]+$/, '');
          for (const s of textSubs) {
            const data = await readAndDelete(`/out_s${s.j}.srt`);
            if (!data || !data.length) continue;
            const label = [s.lang && s.lang !== 'und' ? s.lang : '', s.title].filter(Boolean).join(' · ') || `Track ${s.j + 1}`;
            subs.push({ name: `${base} [${label}].srt`, text: new TextDecoder('utf-8').decode(data) });
          }
        }
        onProgress({ phase: 'done', fraction: 1 });
        return { audio, subs, streams, audioStream: audios[ai] };
      });
    } catch (e) {
      // A crashed wasm instance can't be reused; the next call loads a fresh one (from cache).
      if (ff) { try { ff.terminate(); } catch (err) { /* ignore */ } ff = null; }
      throw e;
    } finally {
      busy = false;
    }
  }

  function cancel() {
    if (ff) { try { ff.terminate(); } catch (e) { /* ignore */ } ff = null; }
    busy = false;
  }

  global.KikiConvert = { convert, cancel, isCached, createInstance, get busy() { return busy; } };
})(window);
