/* Kiki Player — main app. Plain JS, no dependencies. */
(function () {
  'use strict';

  const Store = window.KikiStore;
  const Meta = window.KikiMeta;
  const Subs = window.KikiSubs;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const A = $('#audio');
  const V = $('#video');
  let M = A; // the active media element

  const isIOS = /iP(hone|od|ad)/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isIOS || /Android/i.test(navigator.userAgent);
  // Safari (iPhone, iPad, Mac) can't open MKV at all; those files go through KikiRemux.
  const isSafari = isIOS || (/Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|FxiOS|Edg|Android/.test(navigator.userAgent));
  const isMkv = (f) => /\.mkv$/i.test(f.name) || f.type === 'video/x-matroska';
  const wantsRemux = (f) => isMkv(f) && window.KikiRemux && KikiRemux.supported()
    && (isSafari || localStorage.getItem('kiki.forceRemux') === '1');

  // Browsers (Safari above all) judge a file by its MIME type. iOS hands over .m4b
  // audiobooks as audio/x-m4b or with no type at all, so Safari refuses to play them.
  // Re-label well-known files with a standard type; the bytes are not copied.
  const STD_TYPES = {
    m4b: 'audio/mp4', m4a: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', wav: 'audio/wav',
    flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', caf: 'audio/x-caf',
    mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  };
  function playable(file) {
    const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [])[1];
    const type = ext && STD_TYPES[ext.toLowerCase()];
    return type && file.type !== type ? new Blob([file], { type }) : file;
  }
  // Labels to try, in order, if the browser refuses the file (see the media 'error' handler).
  function sourceVariants(file) {
    const out = [playable(file)];
    if (out[0] !== file) out.push(file);
    if (/\.(m4b|m4a|aac|mp4)$/i.test(file.name)) {
      for (const type of ['audio/x-m4a', 'video/mp4']) if (file.type !== type) out.push(new Blob([file], { type }));
    }
    return out;
  }

  const VIDEO_EXT = /\.(mp4|m4v|mov|mkv|webm|ogv|avi|3gp|ts|mts|m2ts|wmv)$/i;
  const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|wav|flac|ogg|oga|opus|weba|aiff?|caf|amr|wma|mka|alac)$/i;
  const SUB_EXT = /\.(srt|vtt|ass|ssa)$/i;
  const CHAP_EXT = /\.(txt|json|cue|chapters|ffmetadata|chap)$/i;

  /* ======================= Utilities ======================= */
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const finite = (v) => (isFinite(v) && v > 0 ? v : 0);
  const pad = (n) => String(n).padStart(2, '0');
  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    t = Math.floor(t);
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function fmtDur(t) {
    t = Math.max(0, Math.round(t || 0));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    if (h) return m ? `${h}h ${m}m` : `${h}h`;
    if (m) return `${m}m`;
    return `${t}s`;
  }
  function fmtSize(b) {
    if (!b) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
    return (b / Math.pow(1024, i)).toFixed(i > 1 ? 1 : 0) + ' ' + u[i];
  }
  const baseName = (n) => n.replace(/\.[^.]+$/, '');
  const keyOf = (file) => file.name + '|' + file.size;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function hashHue(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) % 360; }
  function setText(el, s) { if (el._t !== s) { el._t = s; el.textContent = s; } }
  const isVideoFile = (f) => (f.type || '').startsWith('video/') || VIDEO_EXT.test(f.name);
  const isMediaFile = (f) => /^(audio|video)\//.test(f.type || '') || VIDEO_EXT.test(f.name) || AUDIO_EXT.test(f.name);
  const isNarrow = () => matchMedia('(max-width: 899px)').matches;

  /* ======================= Settings ======================= */
  const DEFAULTS = {
    skipBack: 15, skipFwd: 30, lockScreen: 'skip', bgAudio: true,
    // Phones (and browsers that can't keep a link to the original file) keep a private copy,
    // so a file reopens from the library without picking it again.
    keepFiles: isMobile || !window.showOpenFilePicker,
    smartRewind: 3, theme: 'auto', subSize: 1, lastRate: 1,
  };
  let settings = Store.getSettings(DEFAULTS);

  function saveSettings() { Store.saveSettings(settings); applySettings(); }
  function applySettings() {
    const root = document.documentElement;
    if (settings.theme === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', settings.theme);
    const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    $('meta[name="theme-color"]').setAttribute('content', dark ? '#0e0d13' : '#f6f4fb');
    $$('[data-skip-icon]').forEach((el) => {
      const dir = el.dataset.skipIcon;
      const svg = skipIcon(dir, el.hasAttribute('data-plain') ? null : (dir === 'back' ? settings.skipBack : settings.skipFwd));
      const old = el.querySelector('svg');
      if (old) old.outerHTML = svg; else el.insertAdjacentHTML('afterbegin', svg);
    });
    $('#btnBack').setAttribute('aria-label', `Back ${settings.skipBack} seconds`);
    $('#btnFwd').setAttribute('aria-label', `Forward ${settings.skipFwd} seconds`);
    $('#stage').style.setProperty('--sub-scale', settings.subSize);
    $$('#sheetSettings [data-setting]').forEach((el) => {
      const k = el.dataset.setting;
      if (el.type === 'checkbox') el.checked = !!settings[k];
      else $$('button', el).forEach((b) => b.classList.toggle('on', String(settings[k]) === b.dataset.v));
    });
    $$('#subSizeSeg button').forEach((b) => b.classList.toggle('on', String(settings.subSize) === b.dataset.v));
    msHandlers();
  }

  /* Skip icon: an almost-closed circle with a solid arrowhead at the top, and the
   * number of seconds drawn inside the same SVG so it is always exactly centred. */
  function skipIcon(dir, n) {
    const fwd = dir === 'fwd';
    const x = (v) => (fwd ? 32 - v : v);
    const arc = `M${x(16)} 5.5A11.5 11.5 0 1 ${fwd ? 0 : 1} ${x(6.04)} 11.25`;
    const head = `M${x(11.2)} 5.5L${x(16.6)} 1.9L${x(16.6)} 9.1Z`;
    const label = n == null ? '' :
      `<text x="16" y="17.4" text-anchor="middle" dominant-baseline="central" fill="currentColor" stroke="none" font-size="${String(n).length > 1 ? 10.5 : 12}" font-weight="700" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" letter-spacing="-0.4">${n}</text>`;
    return `<svg class="skip-ico" viewBox="0 0 32 32" aria-hidden="true"><path d="${arc}" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/><path d="${head}" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>${label}</svg>`;
  }

  /* ======================= State ======================= */
  const S = {
    queue: [], index: -1, entry: null, rec: null, kind: 'audio', url: null,
    title: '', artist: '', album: '', embeddedChapters: [], chapters: [], chapIdx: -2,
    subs: [], subSel: -1, trackEl: null, trackUrl: null, lastSubHtml: '',
    rate: 1, intendPlay: false, pendingSeek: null, seekTries: 0,
    artwork: null, frameCaptured: false, loadToken: 0, lastSave: 0,
    offlineKeys: new Set(), handleKeys: new Set(),
    pseudoFs: false, nativeFs: false, bgHandoff: false, raf: 0,
    meta: null, ext: null, // ext: converted audio playing in A while V shows the (muted) picture
  };

  /* ======================= Scrubber ======================= */
  class Scrubber {
    constructor(el, onSeek) {
      this.el = el;
      this.onSeek = onSeek;
      this.dur = 0;
      this.dragging = false;
      el.setAttribute('role', 'slider');
      el.setAttribute('aria-label', 'Seek');
      el.tabIndex = 0;
      el.innerHTML = '<div class="sc-track"><div class="sc-buf"></div><div class="sc-fill"></div><div class="sc-marks"></div></div><div class="sc-thumb"></div><div class="sc-tip"></div>';
      this.fill = $('.sc-fill', el);
      this.buf = $('.sc-buf', el);
      this.marksEl = $('.sc-marks', el);
      this.thumb = $('.sc-thumb', el);
      this.tip = $('.sc-tip', el);
      el.addEventListener('pointerdown', (e) => {
        if (!this.dur || e.button > 0) return;
        this.dragging = true;
        try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        el.classList.add('dragging');
        this.move(e);
      });
      el.addEventListener('pointermove', (e) => {
        if (this.dragging) this.move(e);
        else if (e.pointerType === 'mouse' && this.dur) this.showTip(this.frac(e));
      });
      el.addEventListener('pointerup', (e) => {
        if (!this.dragging) return;
        this.dragging = false;
        el.classList.remove('dragging');
        this.hideTipSoon();
        this.onSeek(this.frac(e) * this.dur);
      });
      el.addEventListener('pointercancel', () => { this.dragging = false; el.classList.remove('dragging'); this.hideTipSoon(); });
      el.addEventListener('pointerleave', () => { if (!this.dragging) this.tip.classList.remove('show'); });
      el.addEventListener('keydown', (e) => {
        const step = e.shiftKey ? 60 : 10;
        let t = null;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') t = M.currentTime - step;
        else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') t = M.currentTime + step;
        else if (e.key === 'Home') t = 0;
        else if (e.key === 'End') t = this.dur - 1;
        if (t != null) { e.preventDefault(); e.stopPropagation(); this.onSeek(t); }
      });
    }
    frac(e) {
      const r = this.el.getBoundingClientRect();
      return clamp((e.clientX - r.left) / r.width, 0, 1);
    }
    move(e) { const f = this.frac(e); this.draw(f); this.showTip(f); }
    showTip(f) {
      clearTimeout(this.tipTimer);
      const t = f * this.dur;
      const ch = S.chapters[chapterAt(t)];
      this.tip.innerHTML = `<b>${fmt(t)}</b>${ch ? `<span dir="auto">${esc(ch.title)}</span>` : ''}`;
      const w = this.el.clientWidth;
      const tw = this.tip.offsetWidth || 80;
      this.tip.style.left = clamp(f * w, tw / 2, w - tw / 2) + 'px';
      this.tip.classList.add('show');
    }
    hideTipSoon() { clearTimeout(this.tipTimer); this.tipTimer = setTimeout(() => this.tip.classList.remove('show'), 700); }
    draw(f) {
      this.fill.style.transform = `scaleX(${f})`;
      this.thumb.style.left = (f * 100) + '%';
    }
    set(cur, dur, buffered) {
      this.dur = dur;
      if (!this.dragging) this.draw(dur ? clamp(cur / dur, 0, 1) : 0);
      this.buf.style.transform = `scaleX(${dur ? clamp(buffered / dur, 0, 1) : 0})`;
      const now = Math.floor(cur);
      if (this._aria !== now) {
        this._aria = now;
        this.el.setAttribute('aria-valuemin', '0');
        this.el.setAttribute('aria-valuemax', String(Math.floor(dur)));
        this.el.setAttribute('aria-valuenow', String(now));
        this.el.setAttribute('aria-valuetext', `${fmt(cur)} of ${fmt(dur)}`);
      }
    }
    marks(chapters, dur) {
      if (!dur) { this.marksEl.innerHTML = ''; return; }
      let html = '';
      chapters.forEach((c, i) => { if (i > 0 && c.start > 0) html += `<i class="mk-ch" style="left:${(c.start / dur) * 100}%"></i>`; });
      this.marksEl.innerHTML = html;
    }
  }

  const scrub = new Scrubber($('#scrub'), (t) => seek(t));
  const ovScrub = new Scrubber($('#ovScrub'), (t) => seek(t));

  /* ======================= Opening files ======================= */
  const fileInput = $('#fileInput');
  // iOS turns `accept` into its own file-type list, and audiobooks (.m4b) and subtitle
  // files don't match it, so the Files app greys them out. Let iOS show every file;
  // handleFiles() already sorts out what can be played.
  if (isIOS) $$('input[type=file]').forEach((el) => el.removeAttribute('accept'));
  const PICKER_TYPES = [{
    description: 'Audio, video & subtitles',
    accept: {
      'audio/*': ['.mp3', '.m4a', '.m4b', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wav'],
      'video/*': ['.mp4', '.m4v', '.mov', '.mkv', '.webm'],
      'text/plain': ['.srt', '.vtt', '.ass', '.ssa'],
    },
  }];

  async function openPicker() {
    if (window.showOpenFilePicker && !isMobile) {
      try {
        const handles = await window.showOpenFilePicker({ multiple: true, types: PICKER_TYPES });
        const files = await Promise.all(handles.map((h) => h.getFile()));
        handleFiles(files, handles);
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    // Reset just before opening (so the same file can be picked again), never right after a
    // pick: on iOS that can cut off access to the picked file, which long files read for hours.
    fileInput.value = '';
    fileInput.click();
  }

  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    if (files.length) handleFiles(files);
  });

  async function handleFiles(list, handles) {
    handles = handles || [];
    const media = [];
    const subs = [];
    const chaps = [];
    Array.from(list).forEach((f, i) => {
      if (SUB_EXT.test(f.name)) subs.push(f);
      else if (isMediaFile(f)) media.push({ file: f, handle: handles[i] });
      else if (CHAP_EXT.test(f.name)) chaps.push(f);
    });

    if (!media.length) {
      if (!S.entry) {
        toast(subs.length || chaps.length ? 'Open a video or audio file first' : 'That file type isn’t supported');
        return;
      }
      if (subs.length && S.kind !== 'video') toast('Subtitles are for videos only');
      else for (const f of subs) await addSubtitleFile(f, true);
      for (const f of chaps) await importChapterFile(f);
      return;
    }

    media.sort((a, b) => a.file.name.localeCompare(b.file.name, undefined, { numeric: true, sensitivity: 'base' }));
    const entries = media.map(({ file, handle }) => ({ file, key: keyOf(file), name: file.name, handle, subFiles: [] }));
    const videos = entries.filter((e) => isVideoFile(e.file));
    for (const s of subs) {
      const sb = baseName(s.name).toLowerCase();
      const target = videos.find((e) => sb.startsWith(baseName(e.name).toLowerCase())) || (videos.length === 1 ? videos[0] : null);
      if (target) target.subFiles.push(s);
    }
    for (const e of entries) {
      if (e.handle) { Store.putHandle(e.key, e.handle); S.handleKeys.add(e.key); }
    }

    // In a multi-file selection, continue with the most recently played unfinished file.
    let start = 0;
    if (entries.length > 1) {
      let best = -1;
      let bestT = 0;
      entries.forEach((e, i) => {
        const r = Store.get(e.key);
        if (r && !r.finished && r.position > 1 && (r.updatedAt || 0) > bestT) { best = i; bestT = r.updatedAt; }
      });
      if (best >= 0) start = best;
    }
    S.queue = entries;
    loadEntry(start);
    expandPlayer();
    keepCopies(entries.slice(start).concat(entries.slice(0, start))); // the one playing first
    for (const f of chaps) await importChapterFile(f);
  }

  function newRecord(entry) {
    const file = entry.file;
    return {
      key: entry.key, name: file.name, size: file.size, type: file.type,
      kind: isVideoFile(file) ? 'video' : 'audio', duration: 0, position: 0,
      createdAt: Date.now(), rate: settings.lastRate || 1, chapters: null,
    };
  }

  function newEpisodeRecord(entry) {
    return {
      key: entry.key, name: entry.name, size: 0, type: '', kind: entry.kind, duration: entry.ep.dur || 0, position: 0,
      createdAt: Date.now(), rate: settings.lastRate || 1, chapters: null,
      title: entry.title, artist: entry.artist, album: entry.album,
      remote: { url: entry.url, pod: entry.pod.id, ep: entry.ep.id },
    };
  }

  /* ======================= Remembering files (private copies) ======================= */
  // iPhone/Android browsers can't keep a link to a picked file, so the library can only
  // reopen a file if the app keeps its own copy (IndexedDB, on this device only).
  // Copies are made one at a time in the background and removed with the library item.
  const keepQueue = [];
  let keepBusy = false;
  function keepCopies(entries) {
    if (!settings.keepFiles) return;
    for (const e of entries) {
      if (e.handle || S.offlineKeys.has(e.key) || keepQueue.some((q) => q.key === e.key)) continue;
      if (!Store.get(e.key)) Store.put(newRecord(e)); // so every picked part shows in the library
      keepQueue.push(e);
    }
    renderLibrary();
    drainKeepQueue();
  }
  async function drainKeepQueue() {
    if (keepBusy) return;
    keepBusy = true;
    let saved = 0;
    const noRoom = [];
    try {
      await Store.persist(); // ask the browser not to clear this storage on its own
      while (keepQueue.length) {
        const e = keepQueue.shift();
        if (S.offlineKeys.has(e.key) || !Store.get(e.key)) continue;
        const est = await Store.estimate();
        if (est && est.quota && est.quota - (est.usage || 0) < e.file.size * 1.05 + 50e6) { noRoom.push(e.name); continue; }
        try {
          await Store.putFile(e.key, e.file);
          S.offlineKeys.add(e.key);
          saved++;
          renderLibrary();
          if (S.rec && S.rec.key === e.key) updateMoreSheet();
        } catch (err) { noRoom.push(e.name); }
      }
    } finally {
      keepBusy = false;
    }
    if (noRoom.length) {
      toast(`Not enough free space to remember ${noRoom.length === 1 ? `“${noRoom[0]}”` : `${noRoom.length} files`}. You’ll need to pick ${noRoom.length === 1 ? 'it' : 'them'} again next time.`, null, null, 8000);
    } else if (saved && !settings.keptHintShown) {
      settings.keptHintShown = true;
      Store.saveSettings(settings);
      toast('Saved on this device. Next time, just tap it in your library.', null, null, 6000);
    }
  }

  /* ======================= Loading ======================= */
  function teardown() {
    for (const el of [A, V]) {
      el.pause();
      if (el.getAttribute('src')) { el.removeAttribute('src'); try { el.load(); } catch (e) { /* ignore */ } }
    }
    removeTrack();
    if (S.url) URL.revokeObjectURL(S.url);
    S.url = null;
    if (S.ext) URL.revokeObjectURL(S.ext.url);
    S.ext = null;
    if (S.vs) S.vs.destroy();
    S.vs = null;
    S.remuxMode = false;
    S.meta = null;
    V.muted = false;
    hideAudioBanner();
  }

  // The source each element should play: A carries the converted audio when there is one.
  // In remux mode (MKV in Safari) the file itself can't be played: V gets the repackaged
  // stream once it's ready, A only the converted audio.
  const srcFor = (el) => {
    if (el === A) return S.ext ? S.ext.url : S.remuxMode ? null : S.url;
    return S.remuxMode ? (S.vs ? S.vs.url : null) : S.url;
  };
  // Is the picture on screen? (video file, not in audio-only mode, and V is either the
  // active element or following the converted audio).
  const videoShown = () => S.kind === 'video' && (M === V || !!S.ext);

  function computeStart(rec) {
    if (!rec.position || rec.finished) return 0;
    let t = rec.position;
    if (rec.duration && t > rec.duration - 3) return 0;
    if (settings.smartRewind && Date.now() - (rec.updatedAt || 0) > 60000) t -= settings.smartRewind;
    return Math.max(0, t);
  }

  // Opening or switching files never starts playback: the user presses Play.
  async function loadEntry(i) {
    const entry = S.queue[i];
    if (!entry) return;
    saveProgress(true);
    const token = ++S.loadToken;
    teardown();

    const file = entry.file;
    const remote = !!entry.remote; // a podcast episode, streamed from its URL
    S.index = i;
    S.entry = entry;
    let rec = Store.get(entry.key) || (remote ? newEpisodeRecord(entry) : newRecord(entry));
    const start = computeStart(rec);
    if (rec.finished) { rec.finished = false; rec.position = 0; }
    rec.name = remote ? entry.name : file.name;
    rec.updatedAt = Date.now();
    delete rec.bookmarks; // no longer used
    S.rec = rec;
    Store.put(rec);

    S.kind = rec.kind;
    S.title = remote ? entry.title : rec.title || baseName(file.name);
    S.artist = rec.artist || '';
    S.album = rec.album || '';
    S.embeddedChapters = [];
    S.chapters = [];
    S.chapIdx = -2;
    S.chapSig = null;
    S.subs = [];
    S.subSel = -1;
    S.lastSubHtml = '';
    S.frameCaptured = false;
    delete rec.audioOnly; // option removed
    S.pendingSeek = start > 0 ? start : null;
    S.seekTries = 0;
    S.bgHandoff = false;
    S.srcVariants = remote ? null : sourceVariants(file);
    S.srcTry = 0;
    S.url = remote ? entry.url : URL.createObjectURL(S.srcVariants[0]);

    document.body.classList.add('has-media');
    $('#mini').hidden = false;
    if (remote && entry.artwork) Store.setThumb(rec.key, entry.artwork);
    setArtwork(Store.getThumb(rec.key));

    const metaPromise = remote
      ? Promise.resolve({ title: '', artist: '', album: '', cover: null, chapters: [], audioTracks: [], subTracks: [], container: null })
      : Meta.parse(file);

    const el = S.kind === 'video' ? V : A;
    M = el;
    S.remuxMode = !remote && S.kind === 'video' && wantsRemux(file);
    for (const m of S.kind === 'video' ? [V, A] : [A]) { const u = srcFor(m); if (u) m.src = u; } // A: ready for background switching
    if (S.remuxMode) startRemux(token, start);
    setRate(rec.rate || settings.lastRate || 1, false);
    updateModeUI();
    renderInfo();
    renderChapters();
    renderSubsMenu();
    updateTimeUI();
    renderLibrary();
    msMetadata();

    S.intendPlay = false;
    if (start > 30) toast(`Resuming at ${fmt(start)}`);

    // Tags, cover art, chapters.
    const meta = await metaPromise;
    if (token !== S.loadToken) return;
    if (meta.title) S.title = meta.title;
    if (meta.artist) S.artist = meta.artist;
    if (meta.album) S.album = meta.album;
    S.embeddedChapters = meta.chapters;
    S.meta = meta;
    checkAudio(token);
    $('#extractSubsBtn').hidden = !meta.subTracks.some((t) => TEXT_SUB.test(t.codec));
    rec.title = S.title;
    rec.artist = S.artist;
    rec.album = S.album;
    Store.put(rec);
    finalizeChapters();
    renderInfo();
    msMetadata();
    if (!remote) buildArtwork(meta.cover).then(() => renderLibrary());

    // Subtitles: ones picked together with the file, else the ones saved last time.
    if (S.kind !== 'video') {
      // audio: no subtitles
    } else if (entry.subFiles.length) {
      for (const f of entry.subFiles) await addSubtitleFile(f, false);
      selectSub(0);
    } else {
      const saved = await Store.getSubs(rec.key);
      if (token !== S.loadToken) return;
      if (saved && saved.length) {
        saved.forEach((s) => addSubtitleText(s.name, s.text, false));
        const sel = rec.subSel == null ? 0 : rec.subSel;
        selectSub(sel < S.subs.length ? sel : -1);
      }
    }

  }

  // Nothing to play any more: hide the mini player, close the full player, clear the lock screen.
  function closeMedia() {
    teardown();
    S.queue = [];
    S.index = -1;
    S.entry = null;
    S.rec = null;
    S.intendPlay = false;
    S.pendingSeek = null;
    S.title = '';
    S.artist = '';
    S.album = '';
    S.chapters = [];
    S.subs = [];
    M = A;
    document.body.classList.remove('has-media');
    $('#mini').hidden = true;
    collapsePlayer();
    if (isFs()) exitFs();
    if (openSheetEl) closeSheet(true);
    if (navigator.mediaSession) {
      navigator.mediaSession.metadata = null;
      try { navigator.mediaSession.playbackState = 'none'; } catch (e) { /* ignore */ }
    }
    setArtwork(null);
    renderInfo();
    renderChapters();
    updatePlayState();
    renderLibrary();
  }

  /* ======================= Progress ======================= */
  function saveProgress(force) {
    const rec = S.rec;
    if (!rec || !M.getAttribute('src') || S.pendingSeek != null) return;
    const t = M.currentTime;
    if (!isFinite(t)) return;
    const now = Date.now();
    if (!force && now - S.lastSave < 4000) return;
    S.lastSave = now;
    rec.position = t;
    if (finite(M.duration)) rec.duration = M.duration;
    rec.updatedAt = now;
    rec.rate = S.rate;
    Store.put(rec);
    updateLibRow(rec);
  }

  function applyPendingSeek() {
    if (S.pendingSeek == null || M.readyState < 1) return;
    let t = S.pendingSeek;
    const dur = finite(M.duration);
    if (dur && t >= dur - 1) t = 0;
    if (Math.abs(M.currentTime - t) < 1 || S.seekTries > 6) { S.pendingSeek = null; updateTimeUI(); return; }
    S.seekTries++;
    try { M.currentTime = t; } catch (e) { /* retried on canplay */ }
  }

  /* ======================= Playback ======================= */
  function prime(el) {
    // Calling play() inside a user gesture unlocks an element on iOS, so it can be
    // started later without one (needed to hand video over to audio in the background).
    if (el._primed || !el.getAttribute('src')) return;
    el._primed = true;
    try { const p = el.play(); el.pause(); if (p) p.catch(() => {}); } catch (e) { /* ignore */ }
  }

  function play() {
    if (!S.entry) return;
    S.intendPlay = true;
    if (S.kind === 'video') prime(M === V ? A : V);
    const p = M.play();
    if (p) {
      p.catch((err) => {
        if (err && err.name === 'NotAllowedError') { S.intendPlay = false; updatePlayState(); }
      });
    }
  }
  function pause() { S.intendPlay = false; M.pause(); }
  function togglePlay() { if (!S.entry) return; if (M.paused) play(); else pause(); }

  function seek(t) {
    if (!S.entry) return;
    const dur = finite(M.duration);
    t = clamp(t, 0, dur ? dur - 0.25 : Math.max(0, t));
    S.pendingSeek = null;
    try { M.currentTime = t; } catch (e) { return; }
    updateTimeUI();
    S.lastSave = 0;
    setTimeout(() => saveProgress(true), 300);
  }
  function skip(d) { seek((M.currentTime || 0) + d); }

  function setRate(r, persist) {
    r = Math.round(clamp(r, 0.5, 3) * 100) / 100;
    S.rate = r;
    for (const el of [A, V]) {
      el.defaultPlaybackRate = r;
      el.playbackRate = r;
      el.preservesPitch = true;
      el.webkitPreservesPitch = true;
      el.mozPreservesPitch = true;
    }
    if (persist !== false) {
      settings.lastRate = r;
      Store.saveSettings(settings);
      if (S.rec) { S.rec.rate = r; Store.put(S.rec); }
    }
    $$('.speed-label').forEach((el) => { el.textContent = (r === 1 ? '1' : String(r).replace(/0$/, '')) + '×'; });
    setText($('#speedValue'), r.toFixed(2));
    $('#speedRange').value = r;
    $$('#speedChips button').forEach((b) => b.classList.toggle('on', Math.abs(+b.dataset.v - r) < 0.001));
    updateTimeUI();
    msPosition();
  }

  function useElement(target, shouldPlay) {
    if (target === M || !S.url || !srcFor(target)) return;
    const from = M;
    const t = S.pendingSeek != null ? S.pendingSeek : from.currentTime;
    if (target.getAttribute('src') !== srcFor(target)) target.src = srcFor(target);
    target.defaultPlaybackRate = S.rate;
    target.playbackRate = S.rate;
    M = target;
    from.pause();
    if (target.readyState >= 1) { try { target.currentTime = t; } catch (e) { S.pendingSeek = t; } }
    else { S.pendingSeek = t; S.seekTries = 0; }
    if (shouldPlay) { const p = target.play(); if (p) p.catch(() => {}); }
    updateModeUI();
    updatePlayState();
    syncTrackMode();
  }

  /* ======================= Converted audio (MKV with AC-3/DTS etc.) ======================= */
  // Codecs browsers can usually play; anything else gets checked with canPlayType.
  const PLAYABLE = /^(A_AAC|A_MPEG\/L[23]|A_OPUS|A_VORBIS|A_FLAC|A_PCM|mp4a|opus|fLaC|\.mp3|alac|lpcm|sowt|twos|ulaw|alaw)/i;
  const PROBE_TYPES = { A_AC3: 'audio/mp4; codecs="ac-3"', 'ac-3': 'audio/mp4; codecs="ac-3"', A_EAC3: 'audio/mp4; codecs="ec-3"', 'ec-3': 'audio/mp4; codecs="ec-3"' };
  const CODEC_NAMES = [[/AC3|ac-3/i, 'Dolby Digital (AC-3)'], [/EAC3|ec-3/i, 'Dolby Digital Plus'], [/DTS|dts/i, 'DTS'], [/TRUEHD|mlpa/i, 'Dolby TrueHD']];
  const TEXT_SUB = /^(S_TEXT|S_ASS|S_SSA|tx3g|wvtt)/i;

  function codecName(codec) {
    for (const [re, name] of CODEC_NAMES) if (re.test(codec)) return name;
    return codec.replace(/^A_/, '');
  }
  function audioPlayable(track) {
    if (!track || PLAYABLE.test(track.codec)) return true;
    const key = Object.keys(PROBE_TYPES).find((k) => track.codec === k);
    if (key) return !!A.canPlayType(PROBE_TYPES[key]);
    return !/^(A_DTS|A_TRUEHD|A_MLP|dts|mlpa)/i.test(track.codec);
  }
  function defaultAudioIndex(meta) {
    const i = meta.audioTracks.findIndex((t) => t.isDefault);
    return i >= 0 ? i : 0;
  }

  function enableExtAudio(blob, track) {
    if (!S.entry || S.kind !== 'video') return;
    const t = S.pendingSeek != null ? S.pendingSeek : (M.currentTime || 0);
    const wasPlaying = S.intendPlay;
    if (S.ext) URL.revokeObjectURL(S.ext.url);
    S.ext = { url: URL.createObjectURL(blob), track };
    V.muted = true;
    if (!V.getAttribute('src') && srcFor(V)) V.src = srcFor(V);
    M.pause();
    M = A;
    A.src = S.ext.url;
    A.defaultPlaybackRate = S.rate;
    A.playbackRate = S.rate;
    S.pendingSeek = t;
    S.seekTries = 0;
    hideAudioBanner();
    updateModeUI();
    updatePlayState();
    if (wasPlaying) play();
    followerSync(true);
    clearInterval(S.followTimer);
    S.followTimer = setInterval(followerSync, 250);
  }

  // Keep the muted video locked to the audio clock.
  function followerSync(force) {
    if (!S.ext) { clearInterval(S.followTimer); return; }
    const show = videoShown() && (!document.hidden || isPiP());
    if (!show) { if (!V.paused) V.pause(); return; }
    if (V.readyState < 1) return;
    const target = S.pendingSeek != null ? S.pendingSeek : A.currentTime;
    const drift = V.currentTime - target;
    if (A.paused || A.readyState < 3) {
      if (!V.paused) V.pause();
      if (force || Math.abs(drift) > 0.1) { try { V.currentTime = target; } catch (e) { /* ignore */ } }
      return;
    }
    if (force || Math.abs(drift) > 1) {
      try { V.currentTime = target; } catch (e) { /* ignore */ }
      V.playbackRate = S.rate;
    } else if (Math.abs(drift) > 0.06) {
      V.playbackRate = S.rate * (drift > 0 ? 0.94 : 1.06); // gently catch up
    } else if (V.playbackRate !== S.rate) {
      V.playbackRate = S.rate;
    }
    if (V.paused) {
      const p = V.play();
      if (p) p.catch(() => {});
      if (!S.frameCaptured && !(S.rec && Store.getThumb(S.rec.key) && S.rec.thumbSource)) setTimeout(captureFrame, 1500);
    }
  }
  for (const ev of ['play', 'pause', 'seeked', 'ratechange', 'waiting', 'playing']) {
    A.addEventListener(ev, () => { if (S.ext && M === A) followerSync(ev === 'seeked' || ev === 'playing'); });
  }

  /* --- MKV in Safari: repackage the video (KikiRemux) + extract the sound (KikiConvert) --- */
  function remuxBanner(title, text, action, fraction) {
    $('#abTitle').textContent = title;
    $('#abText').textContent = text;
    $('#abAction').hidden = !action;
    if (action) { S.bannerAct = action.act; $('#abAction').textContent = action.label; }
    const bar = $('#abProgress');
    bar.hidden = fraction === undefined;
    bar.classList.toggle('indeterminate', fraction === null);
    if (fraction != null) $('i', bar).style.transform = `scaleX(${fraction})`;
    $('#audioBanner').hidden = false;
  }

  async function startRemux(token, start, confirmed) {
    if (S.remuxing || S.vs) return;
    const entry = S.entry;
    // The first time, the converter (31 MB) has to be downloaded: ask before using data.
    if (!confirmed && !(await KikiConvert.isCached())) {
      if (token !== S.loadToken) return;
      remuxBanner('This browser can’t open MKV files directly',
        'Kiki can play it on this device after a one-time 31 MB download of its converter. Nothing is uploaded.',
        { act: 'remux', label: 'Download & play' });
      return;
    }
    S.remuxing = true;
    remuxBanner('Preparing video…', 'Getting the picture ready for this browser.', null, null);
    try {
      const ctl = await KikiRemux.open(entry.file, V, {
        start,
        onProgress: (p) => {
          if (token !== S.loadToken) return;
          if (p.phase === 'download' && p.fraction < 1) remuxBanner('Preparing video…', `Downloading the converter… ${Math.round(p.fraction * 100)}%`, null, p.fraction);
          else if (p.phase === 'starting' || p.phase === 'probing') remuxBanner('Preparing video…', 'Getting the picture ready for this browser.', null, null);
        },
        onError: (e) => console.warn('[kiki] remux', e),
      });
      if (token !== S.loadToken) { ctl.destroy(); return; }
      S.vs = ctl;
      S.cvCached = true;
      V.src = ctl.url;
      V.defaultPlaybackRate = S.rate;
      V.playbackRate = S.rate;
      if (M === V) { S.pendingSeek = start > 0 ? start : S.pendingSeek; S.seekTries = 0; }
      $('#audioBanner').hidden = true;
      updateModeUI();
      // Now the sound: saved from last time, or extract it (AAC: seconds; Dolby/DTS: minutes).
      const saved = await Store.getAudio(S.rec.key);
      if (token !== S.loadToken) return;
      if (saved && saved.blob) enableExtAudio(saved.blob, saved.track);
      else if (!S.meta || S.meta.audioTracks.length) {
        S.cvMode = 'audio';
        S.cvTrack = S.meta ? defaultAudioIndex(S.meta) : 0;
        runConversion();
      }
    } catch (e) {
      if (token !== S.loadToken) return;
      const msg = (e && e.message) || 'Couldn’t prepare this video.';
      const hasAudio = !S.meta || S.meta.audioTracks.length;
      remuxBanner('Can’t show this video here', msg + (hasAudio ? ' You can still listen to it.' : ''),
        hasAudio ? { act: 'sound-only', label: 'Play sound only' } : null);
    } finally {
      S.remuxing = false;
    }
  }

  /* --- banner + conversion sheet --- */
  function showAudioBanner(kind) {
    if (S.ext || !S.meta) return;
    const tracks = S.meta.audioTracks;
    const tr = tracks[defaultAudioIndex(S.meta)];
    $('#abTitle').textContent = kind === 'unknown' ? 'No sound?' : 'This browser can’t play this file’s audio';
    $('#abText').textContent = kind === 'unknown'
      ? 'The audio may use a format the browser can’t decode. Kiki can convert it.'
      : `${tr ? codecName(tr.codec) : 'This audio format'} isn’t supported here, so the video would be silent. Kiki can convert it on this device.`;
    S.bannerAct = null;
    $('#abAction').hidden = false;
    $('#abAction').textContent = 'Fix audio';
    $('#abProgress').hidden = true;
    $('#audioBanner').hidden = false;
  }
  function hideAudioBanner() { if (!KikiConvert.busy) $('#audioBanner').hidden = true; }

  function openConvertSheet(mode) {
    S.cvMode = mode; // 'audio' | 'subs'
    const meta = S.meta || { audioTracks: [], subTracks: [] };
    const textSubs = meta.subTracks.filter((t) => TEXT_SUB.test(t.codec)).length;
    $('#cvTitle').textContent = mode === 'audio' ? 'Fix audio' : 'Extract subtitles';
    const cached = S.cvCached;
    $('#cvIntro').textContent = (mode === 'audio'
      ? 'Kiki will convert the soundtrack to a format this browser can play. The video stays as it is and the file never leaves this device. A 2-hour film usually takes a few minutes.'
      : 'Kiki will read the subtitle tracks stored inside the file. This reads the whole file, so it can take a minute for a long film.')
      + (cached ? '' : ' The first time, a 31 MB converter is downloaded and then kept for next time.')
      + (mode === 'audio' && textSubs ? ` The ${textSubs} embedded subtitle track${textSubs > 1 ? 's' : ''} will be extracted too.` : '');
    let picks = '';
    if (mode === 'audio' && meta.audioTracks.length > 1) {
      const def = S.cvTrack != null ? S.cvTrack : defaultAudioIndex(meta);
      picks = meta.audioTracks.map((t, i) => `
        <button class="menu-item ${i === def ? 'on' : ''}" type="button" data-cv-track="${i}">
          <svg><use href="#i-headphones"/></svg>
          <span>${esc([t.lang && t.lang !== 'und' ? t.lang.toUpperCase() : '', t.name, codecName(t.codec), t.channels ? (t.channels === 6 ? '5.1' : t.channels === 8 ? '7.1' : t.channels + 'ch') : ''].filter(Boolean).join(' · '))}</span>
        </button>`).join('');
      S.cvTrack = def;
    }
    $('#cvTracks').innerHTML = picks;
    $('#cvTracks').hidden = !picks;
    $('#cvStart').textContent = mode === 'audio' ? 'Convert audio' : 'Extract';
    $('#cvStart').hidden = KikiConvert.busy;
    $('#cvCancel').textContent = KikiConvert.busy ? 'Stop' : 'Cancel';
    $('#cvStatus').hidden = !KikiConvert.busy;
    openSheet('sheetConvert');
  }

  function setConvertProgress(text, fraction) {
    const indet = fraction == null;
    for (const bar of [$('#cvBar').parentElement, $('#abProgress')]) {
      bar.classList.toggle('indeterminate', indet);
      $('i', bar).style.transform = indet ? '' : `scaleX(${fraction})`;
    }
    $('#cvStatusText').textContent = text;
    $('#abText').textContent = text;
  }

  async function runConversion() {
    if (!S.entry || KikiConvert.busy) return;
    const mode = S.cvMode;
    const entry = S.entry;
    const rec = S.rec;
    const token = S.loadToken;
    const track = S.cvTrack || 0;
    $('#cvStart').hidden = true;
    $('#cvCancel').textContent = 'Stop';
    $('#cvStatus').hidden = false;
    $('#audioBanner').hidden = false;
    $('#abTitle').textContent = mode === 'audio' ? (S.remuxMode ? 'Getting the sound ready…' : 'Converting audio…') : 'Extracting subtitles…';
    $('#abAction').hidden = true;
    $('#abProgress').hidden = false;
    const started = Date.now();
    setConvertProgress('Preparing…', null);
    try {
      const result = await KikiConvert.convert(entry.file, {
        audio: mode === 'audio',
        audioIndex: track,
        duration: finite(V.duration) || finite(A.duration) || rec.duration,
        onProgress: (p) => {
          if (p.phase === 'download') setConvertProgress(`Downloading converter… ${Math.round(p.fraction * 100)}%`, p.fraction);
          else if (p.phase === 'starting' || p.phase === 'probing') setConvertProgress('Reading the file…', null);
          else if (p.phase === 'converting') {
            const f = p.fraction || 0;
            const elapsed = (Date.now() - started) / 1000;
            const eta = f > 0.02 ? Math.max(0, elapsed / f - elapsed) : null;
            setConvertProgress(`${mode === 'audio' ? 'Converting' : 'Extracting'}… ${Math.round(f * 100)}%${eta != null ? ` · about ${fmtDur(eta)} left` : ''}`, f);
          }
        },
      });
      S.cvCached = true;
      if (result.audio) await Store.putAudio(rec.key, { blob: result.audio, track }).catch(() => {});
      if (result.subs.length) {
        const saved = (await Store.getSubs(rec.key)) || [];
        const merged = saved.filter((s) => !result.subs.some((n) => n.name === s.name)).concat(result.subs);
        await Store.putSubs(rec.key, merged);
      }
      $('#audioBanner').hidden = true;
      if (token !== S.loadToken) { toast(`Finished converting ${entry.name}. It’s ready next time you open it.`); return; }
      if (result.subs.length) {
        result.subs.forEach((sb) => addSubtitleText(sb.name, sb.text, false));
        persistSubs();
        if (S.subSel < 0) selectSub(S.subs.findIndex((x) => x.name === result.subs[0].name));
      }
      if (result.audio) enableExtAudio(result.audio, track);
      if (openSheetEl && openSheetEl.id === 'sheetConvert') closeSheet();
      toast(result.audio
        ? `${S.remuxMode ? 'Sound ready' : 'Audio fixed'}${result.subs.length ? ` · ${result.subs.length} subtitle track${result.subs.length > 1 ? 's' : ''} added` : ''}. Saved for next time.`
        : `${result.subs.length} subtitle track${result.subs.length > 1 ? 's' : ''} added`);
    } catch (e) {
      const stopped = /terminate|abort/i.test(String(e && (e.message || e)));
      $('#audioBanner').hidden = true;
      if (!stopped) toast(e && e.message ? e.message : 'Conversion failed.', null, null, 7000);
      if (mode === 'audio' && token === S.loadToken && !S.ext) showAudioBanner('codec');
      if (openSheetEl && openSheetEl.id === 'sheetConvert') closeSheet();
    }
  }

  // After metadata is known: restore converted audio, or offer to convert.
  async function checkAudio(token) {
    const meta = S.meta;
    if (!meta || S.kind !== 'video' || S.remuxMode) return;
    const saved = await Store.getAudio(S.rec.key);
    if (token !== S.loadToken) return;
    if (saved && saved.blob) { enableExtAudio(saved.blob, saved.track); return; }
    const tr = meta.audioTracks[defaultAudioIndex(meta)];
    if (tr && !audioPlayable(tr)) showAudioBanner('codec');
  }

  function bufferedEnd() {
    const b = M.buffered;
    const t = M.currentTime;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 1 && b.end(i) >= t) return b.end(i);
    return 0;
  }

  /* --- media element events (both elements; only the active one counts) --- */
  function bindMediaEvents(el) {
    el.addEventListener('loadedmetadata', () => {
      if (el === V && S.kind === 'video' && V.getAttribute('src') && !V.videoWidth && !V.videoHeight) {
        // An .mp4 with only an audio track: treat it as audio.
        S.kind = 'audio';
        if (S.rec) { S.rec.kind = 'audio'; Store.put(S.rec); }
        if (isFs()) exitFs();
        removeTrack();
        S.lastSubHtml = null;
        $('#subsBox').innerHTML = '';
        if (M === V) useElement(A, S.intendPlay);
        else updateModeUI();
        V.removeAttribute('src');
        try { V.load(); } catch (e) { /* ignore */ }
        return;
      }
      if (el !== M) return;
      if (M.playbackRate !== S.rate) M.playbackRate = S.rate;
      applyPendingSeek();
      finalizeChapters();
      updateTimeUI();
      msPosition();
    });
    el.addEventListener('canplay', () => { if (el === M) applyPendingSeek(); });
    el.addEventListener('seeked', () => {
      if (el !== M) return;
      applyPendingSeek();
      updateTimeUI();
      msPosition();
    });
    el.addEventListener('durationchange', () => { if (el === M) { finalizeChapters(); updateTimeUI(); msPosition(); } });
    el.addEventListener('timeupdate', () => {
      if (el !== M) return;
      if (!S.raf) updateTimeUI();
      saveProgress(false);
    });
    el.addEventListener('play', () => { if (el === M) updatePlayState(); });
    el.addEventListener('playing', () => {
      if (el !== M) return;
      if (M.playbackRate !== S.rate) M.playbackRate = S.rate;
      $('#spinner').hidden = true;
      updatePlayState();
      msPosition();
      if (el === V && !S.frameCaptured && !(S.rec && Store.getThumb(S.rec.key))) setTimeout(captureFrame, 1500);
      if (el === V && !S.ext && !(S.entry && S.entry.remote) && 'webkitAudioDecodedByteCount' in V) {
        const token = S.loadToken;
        setTimeout(() => {
          if (token !== S.loadToken || S.ext || M !== V || V.paused || V.muted) return;
          if (S.meta && S.meta.container && !S.meta.audioTracks.length) return; // genuinely silent file
          if (V.webkitAudioDecodedByteCount === 0 && V.webkitVideoDecodedByteCount > 0 && $('#audioBanner').hidden) showAudioBanner('unknown');
        }, 3000);
      }
    });
    el.addEventListener('pause', () => {
      if (el !== M) return;
      updatePlayState();
      saveProgress(true);
      // A pause we did not ask for (headphones unplugged, a call…) ends the intent to play,
      // unless the page is going to the background (handled by the visibility handler).
      setTimeout(() => { if (M === el && el.paused && !document.hidden) S.intendPlay = false; }, 400);
    });
    el.addEventListener('waiting', () => { if (el === M && !M.paused) $('#spinner').hidden = false; });
    el.addEventListener('seeking', () => { if (el === M && !M.paused) $('#spinner').hidden = false; });
    el.addEventListener('canplaythrough', () => { if (el === M) $('#spinner').hidden = true; });
    el.addEventListener('ratechange', () => {
      // Some browsers reset the rate on source changes; enforce ours.
      if (el === M && Math.abs(M.playbackRate - S.rate) > 0.001 && M.playbackRate !== 0) {
        S.rate = M.playbackRate;
        setRate(S.rate);
      }
    });
    el.addEventListener('ended', () => {
      if (el !== M) return;
      S.intendPlay = false;
      if (S.entry && S.entry.remote) { KikiPods.dismiss(S.entry.ep.id); renderInbox(); }
      if (S.rec) {
        S.rec.finished = true;
        S.rec.position = 0;
        S.rec.updatedAt = Date.now();
        Store.put(S.rec);
        updateLibRow(S.rec);
      }
      updatePlayState();
      if (S.index + 1 < S.queue.length) {
        loadEntry(S.index + 1); // ready, but waits for Play
      } else {
        closeMedia(); // nothing left: no "now playing" for something that's over
      }
    });
    el.addEventListener('error', () => {
      if (el !== M || !el.getAttribute('src')) return;
      const code = el.error ? el.error.code : 0;
      // Refused? Try the same file under another type label, keeping the position.
      if ((code === 3 || code === 4) && el === V && !S.remuxMode && S.entry && S.entry.file && isMkv(S.entry.file) && window.KikiRemux && KikiRemux.supported()) {
        // This browser can't open MKV either: repackage it.
        S.remuxMode = true;
        for (const m of [A, V]) { m.removeAttribute('src'); try { m.load(); } catch (e) { /* ignore */ } }
        startRemux(S.loadToken, S.pendingSeek != null ? S.pendingSeek : 0);
        return;
      }
      if (S.remuxMode && el === A) return;
      if ((code === 3 || code === 4) && !S.ext && !S.remuxMode && S.srcVariants && S.srcTry + 1 < S.srcVariants.length && el.getAttribute('src') === S.url) {
        const t = S.pendingSeek != null ? S.pendingSeek : el.currentTime || 0;
        URL.revokeObjectURL(S.url);
        S.url = URL.createObjectURL(S.srcVariants[++S.srcTry]);
        S.pendingSeek = t > 0 ? t : null;
        S.seekTries = 0;
        for (const m of [A, V]) if (m.getAttribute('src')) m.src = S.url;
        return;
      }
      $('#spinner').hidden = true;
      const name = S.entry ? S.entry.name : 'This file';
      const why = ['', 'aborted', 'network/read error', 'decode error', 'format not supported'][code] || 'error';
      const type = S.entry && S.entry.file ? S.entry.file.type || 'no type' : 'stream';
      if (S.entry && S.entry.remote) {
        toast(code === 2 ? 'The episode stopped loading. Check your connection and press Play again.' : 'This episode can’t be played (the podcast’s server refused it).', null, null, 8000);
        updatePlayState();
        return;
      }
      if (code === 3 || code === 4) toast(`${name} can’t be played in this browser (${why}; ${type}).`, null, null, 9000);
      else toast(`Couldn’t read ${name} (${why}; ${type}). Try picking it again.`, null, null, 9000);
      updatePlayState();
    });
    el.addEventListener('progress', () => { if (el === M && M.paused) updateTimeUI(); });
  }
  bindMediaEvents(A);
  bindMediaEvents(V);

  /* ======================= UI updates ======================= */
  const PLAY_ICON = '<svg><use href="#i-play"/></svg>';
  const PAUSE_ICON = '<svg><use href="#i-pause"/></svg>';

  function updatePlayState() {
    const playing = !!S.entry && !M.paused && !M.ended;
    for (const id of ['#btnPlay', '#miniPlay', '#ovPlay']) {
      const b = $(id);
      if (b._playing !== playing) {
        b._playing = playing;
        b.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
        b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      }
    }
    document.body.classList.toggle('is-playing', playing);
    if (navigator.mediaSession) navigator.mediaSession.playbackState = S.entry ? (playing ? 'playing' : 'paused') : 'none';
    if (playing) startLoop(); else stopLoop();
    if (playing) requestWakeLock(); else releaseWakeLock();
    if (playing && isFs()) bumpOverlay(); else if (!playing) showOverlay(true);
    updateTimeUI();
  }

  function startLoop() {
    if (S.raf || document.hidden) return;
    const tick = () => { updateTimeUI(); S.raf = requestAnimationFrame(tick); };
    S.raf = requestAnimationFrame(tick);
  }
  function stopLoop() { if (S.raf) cancelAnimationFrame(S.raf); S.raf = 0; }

  function updateTimeUI() {
    const cur = S.pendingSeek != null ? S.pendingSeek : (M.currentTime || 0);
    const dur = finite(M.duration) || (S.rec && S.rec.duration) || 0;
    const buf = bufferedEnd();
    scrub.set(cur, dur, buf);
    if (isFs() || S.pseudoFs) ovScrub.set(cur, dur, buf);
    setText($('#tCur'), fmt(cur));
    setText($('#tRem'), '-' + fmt(Math.max(0, dur - cur) / S.rate));
    setText($('#ovTime'), `${fmt(cur)} / ${fmt(dur)}`);
    $('#miniFill').style.transform = `scaleX(${dur ? cur / dur : 0})`;

    const idx = chapterAt(cur);
    if (idx !== S.chapIdx) onChapterChange(idx);
    const ch = S.chapters[idx];
    if (ch) {
      setText($('#tChap'), `${idx + 1}/${S.chapters.length} · ${fmt(Math.max(0, ch.end - cur) / S.rate)} left`);
      const f = clamp((cur - ch.start) / ((ch.end - ch.start) || 1), 0, 1);
      for (const bar of S.activeBars || []) bar.style.transform = `scaleX(${f})`;
    } else {
      setText($('#tChap'), S.rate !== 1 && dur ? `${S.rate}× speed` : '');
    }
    renderSubs(cur);
  }

  function renderInfo() {
    const ch = S.chapters[S.chapIdx];
    setText($('#npTitle'), S.title);
    const sub = ch ? ch.title : [S.artist, S.album].filter(Boolean).join(' · ') || (S.entry ? S.entry.name : '');
    setText($('#npSub'), sub);
    setText($('#miniTitle'), S.title);
    setText($('#miniSub'), ch ? ch.title : (S.artist || (S.kind === 'video' ? 'Video' : 'Audio')));
    setText($('#ovTitle'), S.title);
    setText($('#ovChapter'), ch ? ch.title : '');
    setText($('#topKind'), S.kind === 'video' ? 'Now watching' : 'Now listening');
    document.title = S.entry ? `${S.title} · Kiki` : 'Kiki Player';
  }

  function updateModeUI() {
    const stage = $('#stage');
    const showVideo = videoShown();
    stage.classList.toggle('video', showVideo);
    stage.classList.toggle('audio', !showVideo);
    $('#player').classList.toggle('is-video', S.kind === 'video');
    document.body.classList.toggle('kind-video', S.kind === 'video');
    const pipOk = S.kind === 'video' && (document.pictureInPictureEnabled || (V.webkitSupportsPresentationMode && V.webkitSupportsPresentationMode('picture-in-picture')));
    $('#btnPip').hidden = !pipOk;
    renderInfo();
  }

  /* ======================= Artwork ======================= */
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function drawFallbackArt(g, size) {
    const hue = hashHue(S.title || 'kiki');
    const grad = g.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, `hsl(${hue}, 62%, 46%)`);
    grad.addColorStop(1, `hsl(${(hue + 50) % 360}, 70%, 24%)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    g.fillStyle = 'rgba(255,255,255,0.92)';
    g.font = `600 ${size * 0.075}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
    g.textBaseline = 'top';
    const words = (S.title || '').split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (g.measureText(test).width > size * 0.8 && line) { lines.push(line); line = w; } else line = test;
      if (lines.length >= 4) break;
    }
    if (line && lines.length < 5) lines.push(line);
    lines.forEach((l, i) => g.fillText(l, size * 0.1, size * 0.1 + i * size * 0.095, size * 0.8));
    g.fillStyle = 'rgba(255,255,255,0.35)';
    const bars = [0.35, 0.6, 0.9, 0.55, 0.3];
    bars.forEach((h, i) => {
      const bw = size * 0.05;
      const x = size * 0.1 + i * bw * 1.8;
      const bh = size * 0.22 * h;
      g.fillRect(x, size * 0.84 - bh, bw, bh);
    });
  }

  function finishArtwork(canvas) {
    const art = canvas.toDataURL('image/jpeg', 0.88);
    const t = document.createElement('canvas');
    t.width = t.height = 160;
    t.getContext('2d').drawImage(canvas, 0, 0, 160, 160);
    const thumb = t.toDataURL('image/jpeg', 0.8);
    const p = document.createElement('canvas');
    p.width = p.height = 1;
    const pg = p.getContext('2d');
    pg.drawImage(canvas, 0, 0, 1, 1);
    const [r, g, b] = pg.getImageData(0, 0, 1, 1).data;
    $('#player').style.setProperty('--tint', `${r}, ${g}, ${b}`);
    return { art, thumb };
  }

  async function buildArtwork(coverBlob) {
    const size = 512;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    let drew = false;
    if (coverBlob) {
      const url = URL.createObjectURL(coverBlob);
      try {
        const img = await loadImage(url);
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        g.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
        drew = true;
      } catch (e) { /* bad image */ }
      URL.revokeObjectURL(url);
    }
    if (!drew) {
      // Keep a previously captured video frame if we have one.
      const existing = S.rec && Store.getThumb(S.rec.key);
      if (existing && S.rec.thumbSource === 'frame') {
        try {
          const img = await loadImage(existing);
          g.drawImage(img, 0, 0, size, size);
          S.frameCaptured = true;
          drew = true;
        } catch (e) { /* ignore */ }
      }
    }
    if (!drew) drawFallbackArt(g, size);
    const { art, thumb } = finishArtwork(c);
    if (S.rec) {
      Store.setThumb(S.rec.key, thumb);
      if (coverBlob) S.rec.thumbSource = 'cover';
    }
    setArtwork(art);
  }

  function captureFrame() {
    if (S.frameCaptured || !videoShown() || V.readyState < 2 || !V.videoWidth) return;
    S.frameCaptured = true;
    try {
      const size = 512;
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      const s = Math.min(V.videoWidth, V.videoHeight);
      g.drawImage(V, (V.videoWidth - s) / 2, (V.videoHeight - s) / 2, s, s, 0, 0, size, size);
      const { art, thumb } = finishArtwork(c);
      if (S.rec) { Store.setThumb(S.rec.key, thumb); S.rec.thumbSource = 'frame'; Store.put(S.rec); }
      setArtwork(art);
      renderLibrary();
    } catch (e) { /* ignore */ }
  }

  function setArtwork(src) {
    S.artwork = src || null;
    const img = $('#artImg');
    if (src) { img.src = src; img.hidden = false; } else { img.removeAttribute('src'); img.hidden = true; }
    $('#miniThumb').style.backgroundImage = src ? `url("${src}")` : '';
    msMetadata();
  }

  /* ======================= Chapters ======================= */
  function finalizeChapters() {
    if (!S.rec) return;
    const src = (S.rec.chapters && S.rec.chapters.length) ? S.rec.chapters : S.embeddedChapters;
    const dur = finite(M.duration) || S.rec.duration || 0;
    let list = src
      .map((c) => ({ start: c.start, title: c.title }))
      .filter((c) => !dur || c.start < dur - 0.5)
      .sort((a, b) => a.start - b.start);
    list = list.filter((c, i, a) => i === 0 || c.start - a[i - 1].start > 0.5);
    list.forEach((c, i) => { c.end = i + 1 < list.length ? list[i + 1].start : (dur || c.start + 1); });
    const sig = JSON.stringify(list);
    if (sig === S.chapSig) return;
    S.chapSig = sig;
    S.chapters = list;
    S.chapIdx = -2;
    renderChapters();
    updateTimeUI();
  }

  function chapterAt(t) {
    const c = S.chapters;
    if (!c.length || t < c[0].start) return -1;
    let lo = 0;
    let hi = c.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (c[mid].start <= t + 0.05) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  function onChapterChange(idx) {
    S.chapIdx = idx;
    S.activeBars = [];
    $$('.ch-row').forEach((row) => {
      const on = +row.dataset.i === idx;
      row.classList.toggle('active', on);
      const bar = $('.row-bar i', row);
      if (on) S.activeBars.push(bar); else bar.style.transform = 'scaleX(0)';
    });
    renderInfo();
    msMetadata();
  }

  function renderChapters() {
    const html = S.chapters.map((c, i) => `
      <li class="row ch-row" data-i="${i}">
        <button class="row-main" type="button" data-act="chapter" data-i="${i}">
          <span class="row-idx">${i + 1}</span>
          <span class="row-text"><span class="row-title" dir="auto">${esc(c.title)}</span><span class="row-meta">${fmt(c.start)} · ${fmtDur(c.end - c.start)}</span></span>
          <span class="row-bar"><i></i></span>
        </button>
      </li>`).join('');
    $('#chapList').innerHTML = html;
    $('#chapListSheet').innerHTML = html;
    $('#chapEmpty').hidden = S.chapters.length > 0;
    $('#chapListSheetEmpty').hidden = S.chapters.length > 0;
    setText($('#chapCount'), S.chapters.length ? String(S.chapters.length) : '');
    const hasChapters = S.chapters.length > 0;
    $('#btnPrevCh').disabled = !hasChapters && S.queue.length < 2;
    $('#btnNextCh').disabled = !hasChapters && S.queue.length < 2;
    $('#clearChapItem').hidden = !(S.rec && S.rec.chapters && S.rec.chapters.length);
    updateMarks();
    S.chapIdx = -2;
  }

  function updateMarks() {
    const dur = finite(M.duration) || (S.rec && S.rec.duration) || 0;
    scrub.marks(S.chapters, dur);
    ovScrub.marks(S.chapters, dur);
  }

  function prevChapter() {
    const cur = M.currentTime;
    const idx = chapterAt(cur);
    if (idx >= 0) {
      const ch = S.chapters[idx];
      if (cur - ch.start > 3 || idx === 0) seek(ch.start);
      else seek(S.chapters[idx - 1].start);
      return;
    }
    if (S.chapters.length) { seek(0); return; }
    if (cur > 3) seek(0);
    else if (S.index > 0) loadEntry(S.index - 1);
  }
  function nextChapter() {
    const idx = chapterAt(M.currentTime);
    if (S.chapters.length && idx + 1 < S.chapters.length) { seek(S.chapters[idx + 1].start); return; }
    if (S.index + 1 < S.queue.length) loadEntry(S.index + 1);
  }

  function setImportedChapters(list, label) {
    if (!S.rec) return;
    if (!list.length) { toast('No chapter timestamps found'); return; }
    S.rec.chapters = list.map((c) => ({ start: c.start, title: c.title }));
    Store.put(S.rec);
    S.chapSig = null;
    finalizeChapters();
    renderChapters();
    toast(`${list.length} chapters ${label || 'imported'}`);
  }
  async function importChapterFile(file) {
    try {
      const text = await Subs.decodeFile(file);
      setImportedChapters(Meta.parseChapterText(text), 'imported');
    } catch (e) { toast('Couldn’t read that chapter file'); }
  }

  /* ======================= Subtitles ======================= */
  async function addSubtitleFile(file, select) {
    if (S.kind !== 'video') { toast('Subtitles are for videos only'); return; }
    try {
      const text = await Subs.decodeFile(file);
      if (addSubtitleText(file.name, text, select)) persistSubs();
    } catch (e) { toast(`Couldn’t read ${file.name}`); }
  }
  function addSubtitleText(name, text, select) {
    const cues = Subs.parse(text, name);
    if (!cues.length) { toast(`No subtitles found in ${name}`); return false; }
    const existing = S.subs.findIndex((s) => s.name === name);
    if (existing >= 0) S.subs.splice(existing, 1);
    S.subs.push({ name, text, cues });
    if (select) { selectSub(S.subs.length - 1); toast(`Subtitles on: ${name}`); }
    renderSubsMenu();
    return true;
  }
  function persistSubs() {
    if (S.rec) Store.putSubs(S.rec.key, S.subs.map(({ name, text }) => ({ name, text })));
  }
  function selectSub(i) {
    S.subSel = i;
    if (S.rec) { S.rec.subSel = i; Store.put(S.rec); }
    S.lastSubHtml = null;
    rebuildTrack();
    renderSubsMenu();
    renderSubs(M.currentTime || 0);
    const on = i >= 0;
    $('#btnCc').classList.toggle('on', on);
    $('#ovCc').classList.toggle('on', on);
  }
  function subOffset() { return (S.rec && S.rec.subOffset) || 0; }

  function renderSubs(t) {
    const sub = S.kind === 'video' ? S.subs[S.subSel] : null;
    let html = '';
    if (sub && !S.nativeFs) {
      const cues = Subs.activeCues(sub.cues, t - subOffset());
      html = cues.map((c) => Subs.toHtml(c.text)).join('<br>');
    }
    if (html !== S.lastSubHtml) {
      S.lastSubHtml = html;
      $('#subsBox').innerHTML = html ? `<div class="subs-inner">${html}</div>` : '';
    }
  }

  function removeTrack() {
    if (S.trackEl) { S.trackEl.remove(); S.trackEl = null; }
    if (S.trackUrl) { URL.revokeObjectURL(S.trackUrl); S.trackUrl = null; }
  }
  // A real <track> is only needed where we can't draw our own captions:
  // iPhone native full screen and Picture-in-Picture.
  function rebuildTrack() {
    removeTrack();
    const sub = S.subs[S.subSel];
    if (!sub || S.kind !== 'video') return;
    S.trackUrl = URL.createObjectURL(new Blob([Subs.toVtt(sub.cues, subOffset())], { type: 'text/vtt' }));
    const tr = document.createElement('track');
    tr.kind = 'subtitles';
    tr.label = baseName(sub.name);
    tr.src = S.trackUrl;
    V.appendChild(tr);
    S.trackEl = tr;
    setTimeout(syncTrackMode, 0);
  }
  function syncTrackMode() {
    if (!S.trackEl || !S.trackEl.track) return;
    S.trackEl.track.mode = (S.nativeFs || isPiP()) ? 'showing' : 'hidden';
  }

  function renderSubsMenu() {
    const items = [`<button class="menu-item ${S.subSel < 0 ? 'on' : ''}" type="button" data-sub="-1"><svg><use href="#i-x"/></svg><span>Off</span></button>`];
    S.subs.forEach((s, i) => {
      items.push(`<button class="menu-item ${S.subSel === i ? 'on' : ''}" type="button" data-sub="${i}"><svg><use href="#i-cc"/></svg><span dir="auto">${esc(s.name)}</span><small>${s.cues.length} lines</small></button>`);
    });
    $('#subsMenu').innerHTML = items.join('');
    const off = subOffset();
    setText($('#subOffset'), (off > 0 ? '+' : '') + off.toFixed(1) + ' s');
  }

  let trackRebuildTimer = 0;
  function changeSubOffset(d) {
    if (!S.rec) return;
    S.rec.subOffset = Math.round(((S.rec.subOffset || 0) + d) * 10) / 10;
    Store.put(S.rec);
    renderSubsMenu();
    S.lastSubHtml = null;
    renderSubs(M.currentTime || 0);
    clearTimeout(trackRebuildTimer);
    trackRebuildTimer = setTimeout(rebuildTrack, 600);
  }

  /* ======================= Background, PiP, wake lock ======================= */
  function isPiP() {
    return document.pictureInPictureElement === V || V.webkitPresentationMode === 'picture-in-picture';
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveProgress(true);
      stopLoop();
      if (S.ext) followerSync();
      else if (isMobile && settings.bgAudio && S.kind === 'video' && M === V && S.intendPlay && !isPiP()) {
        S.bgHandoff = true;
        useElement(A, true);
      }
    } else {
      if (S.bgHandoff) {
        S.bgHandoff = false;
        if (S.kind === 'video' && M === A && !S.ext) useElement(V, !A.paused);
      }
      if (S.ext) followerSync(true);
      if (!M.paused) startLoop();
      requestWakeLock();
      updateTimeUI();
    }
  });
  window.addEventListener('pagehide', () => saveProgress(true));
  window.addEventListener('beforeunload', () => saveProgress(true));

  let wakeLock = null;
  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || document.hidden) return;
    if (!videoShown() || M.paused) { releaseWakeLock(); return; }
    if (wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) { /* not allowed */ }
  }
  function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

  async function togglePip() {
    if (S.kind !== 'video') return;
    if (M !== V && !S.ext) useElement(V, S.intendPlay);
    try {
      if (document.pictureInPictureEnabled) {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await V.requestPictureInPicture();
      } else if (V.webkitSetPresentationMode) {
        V.webkitSetPresentationMode(V.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
      }
    } catch (e) { toast('Picture-in-Picture isn’t available right now'); }
  }
  V.addEventListener('enterpictureinpicture', syncTrackMode);
  V.addEventListener('leavepictureinpicture', syncTrackMode);
  V.addEventListener('webkitpresentationmodechanged', syncTrackMode);

  /* ======================= Full screen ======================= */
  const stage = $('#stage');
  const fsElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  const isFs = () => !!fsElement() || S.pseudoFs;

  // Real browser full screen first (like YouTube): the page's player fills the screen
  // and the browser UI disappears. iPhone has no Fullscreen API for pages, so videos use
  // Safari's native player there; only audio on iPhone uses an in-page expanded view.
  async function enterFs() {
    const root = document.documentElement;
    const req = root.requestFullscreen || root.webkitRequestFullscreen;
    const enabled = !!req && (document.fullscreenEnabled || document.webkitFullscreenEnabled);
    const embedded = window.self !== window.top;
    if (enabled) {
      try {
        const p = req.call(root, { navigationUI: 'hide' });
        if (p && p.then) await p;
        if (S.kind === 'video' && V.videoWidth > V.videoHeight && screen.orientation && screen.orientation.lock) {
          screen.orientation.lock('landscape').catch(() => {});
        }
        return;
      } catch (e) {
        console.warn('Full screen refused:', e);
      }
    }
    if (!enabled && S.kind === 'video' && videoShown() && V.webkitEnterFullscreen && !embedded) {
      try { V.webkitEnterFullscreen(); return; } catch (e) { /* fall through */ }
    }
    S.pseudoFs = true;
    updateFsUI();
    if (embedded) toast('Full screen is blocked inside this preview or frame. Open Kiki in its own browser tab for real full screen.', null, null, 7000);
    else if (enabled) toast('The browser refused full screen, so the player is expanded instead.', null, null, 5000);
  }
  function exitFs() {
    if (fsElement()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) exit.call(document);
    }
    if (S.pseudoFs) { S.pseudoFs = false; updateFsUI(); }
  }
  function toggleFs() {
    if (isFs()) exitFs();
    else if (S.kind === 'video') enterFs(); // full screen is for video only
  }
  function updateFsUI() {
    const on = isFs();
    stage.classList.toggle('fs', on);
    document.body.classList.toggle('in-fs', on);
    if (on) { showOverlay(); updateTimeUI(); }
    else if (screen.orientation && screen.orientation.unlock) { try { screen.orientation.unlock(); } catch (e) { /* ignore */ } }
  }
  document.addEventListener('fullscreenchange', updateFsUI);
  document.addEventListener('webkitfullscreenchange', updateFsUI);
  V.addEventListener('webkitbeginfullscreen', () => { S.nativeFs = true; syncTrackMode(); renderSubs(M.currentTime); });
  V.addEventListener('webkitendfullscreen', () => {
    S.nativeFs = false;
    syncTrackMode();
    S.lastSubHtml = null;
    renderSubs(M.currentTime);
    setTimeout(updatePlayState, 100);
  });

  let ovTimer = 0;
  function showOverlay(sticky) {
    stage.classList.add('ov-show');
    clearTimeout(ovTimer);
    if (!sticky && !M.paused) ovTimer = setTimeout(() => stage.classList.remove('ov-show'), 3000);
  }
  function bumpOverlay() { if (stage.classList.contains('ov-show')) showOverlay(); }
  function toggleOverlay() {
    if (stage.classList.contains('ov-show') && !M.paused) { stage.classList.remove('ov-show'); clearTimeout(ovTimer); }
    else showOverlay();
  }
  stage.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && isFs()) showOverlay(); });

  // Tap: play/pause (inline) or show controls (full screen). Double-tap sides: skip.
  let lastTap = 0;
  let tapTimer = 0;
  let lastPointer = 'touch';
  $('#tapZone').addEventListener('pointerdown', (e) => { lastPointer = e.pointerType; });
  $('#tapZone').addEventListener('click', (e) => {
    if (!S.entry) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const now = Date.now();
    if (now - lastTap < 300) {
      clearTimeout(tapTimer);
      lastTap = 0;
      if (lastPointer === 'mouse') { if (S.kind === 'video') toggleFs(); } // double-click = full screen, like YouTube
      else if (x < 0.4) { skip(-settings.skipBack); flash('L', settings.skipBack); }
      else if (x > 0.6) { skip(settings.skipFwd); flash('R', settings.skipFwd); }
      else if (S.kind === 'video') toggleFs();
      return;
    }
    lastTap = now;
    tapTimer = setTimeout(() => { if (isFs()) toggleOverlay(); else togglePlay(); }, 280);
  });
  $('#tapZone').addEventListener('dblclick', (e) => e.preventDefault());

  function flash(side, n) {
    const el = $('#flash' + side);
    $('span', el).textContent = (side === 'L' ? '−' : '+') + n + 's';
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }

  /* ======================= Media Session ======================= */
  const ms = 'mediaSession' in navigator ? navigator.mediaSession : null;
  function msMetadata() {
    if (!ms || !window.MediaMetadata) return;
    if (!S.entry) { ms.metadata = null; return; }
    const ch = S.chapters[S.chapIdx];
    try {
      ms.metadata = new MediaMetadata({
        title: ch ? ch.title : S.title,
        artist: ch ? S.title : (S.artist || ''),
        album: ch ? (S.artist || S.album || '') : (S.album || ''),
        artwork: S.artwork ? [{ src: S.artwork, sizes: '512x512', type: 'image/jpeg' }] : [],
      });
    } catch (e) { /* ignore */ }
  }
  function msPosition() {
    if (!ms || !ms.setPositionState) return;
    const d = M.duration;
    if (!isFinite(d) || d <= 0) return;
    try {
      ms.setPositionState({ duration: d, playbackRate: M.playbackRate || S.rate || 1, position: clamp(M.currentTime || 0, 0, d) });
    } catch (e) { /* ignore */ }
  }
  function msHandlers() {
    if (!ms) return;
    const set = (a, h) => { try { ms.setActionHandler(a, h); } catch (e) { /* unsupported action */ } };
    set('play', () => play());
    set('pause', () => pause());
    set('stop', () => pause());
    set('seekbackward', (d) => skip(-((d && d.seekOffset) || settings.skipBack)));
    set('seekforward', (d) => skip((d && d.seekOffset) || settings.skipFwd));
    set('seekto', (d) => {
      if (d.fastSeek && 'fastSeek' in M) { M.fastSeek(d.seekTime); S.pendingSeek = null; }
      else seek(d.seekTime);
      msPosition();
    });
    // On iOS, registering track handlers replaces the ±skip buttons, so only do it when asked.
    if (settings.lockScreen === 'chapters') {
      set('previoustrack', () => prevChapter());
      set('nexttrack', () => nextChapter());
    } else {
      set('previoustrack', null);
      set('nexttrack', null);
    }
  }

  /* ======================= Library ======================= */
  function libRowHtml(r) {
    const thumb = Store.getThumb(r.key);
    const pct = r.finished ? 100 : (r.duration ? clamp((r.position / r.duration) * 100, 0, 100) : 0);
    let status;
    if (r.finished) status = 'Finished';
    else if (r.duration && r.position > 1) status = `${fmtDur((r.duration - r.position) / (r.rate || 1))} left`;
    else if (r.duration) status = fmtDur(r.duration);
    else status = 'Not started';
    const kindIcon = r.kind === 'video' ? 'i-film' : 'i-music';
    const offline = S.offlineKeys.has(r.key);
    const current = S.rec && S.rec.key === r.key;
    const hue = hashHue(r.title || r.name);
    return `
      <li class="lib-item ${current ? 'current' : ''}" data-key="${esc(r.key)}">
        <button class="lib-open" type="button" data-act="open">
          <span class="lib-thumb" style="${thumb ? `background-image:url('${thumb}')` : `background:linear-gradient(135deg,hsl(${hue},60%,45%),hsl(${(hue + 50) % 360},70%,25%))`}">${thumb ? '' : `<svg><use href="#${kindIcon}"/></svg>`}</span>
          <span class="lib-text">
            <span class="lib-title" dir="auto">${esc(r.title || baseName(r.name))}</span>
            <span class="lib-meta"><svg><use href="#${kindIcon}"/></svg><span class="lib-status">${esc(status)}</span>${offline ? '<span class="badge">On device</span>' : ''}</span>
            <span class="lib-progress"><i style="transform:scaleX(${pct / 100})"></i></span>
          </span>
        </button>
        <button class="icon-btn sm lib-del" type="button" data-act="remove" aria-label="Remove from library"><svg><use href="#i-trash"/></svg></button>
      </li>`;
  }

  function renderLibrary() {
    const recs = Store.all().filter((r) => !r.remote);
    if (window.KikiPods && $('#inboxList')) renderInbox();
    if (S.podView && openSheetEl && openSheetEl.id === 'sheetPodcast') {
      $('#pdEpisodes').innerHTML = S.podView.episodes.map((ep) => episodeRowHtml(ep, S.podView.podcast, { desc: true })).join('');
    }
    const rows = recs.map(libRowHtml).join('');
    const count = recs.length ? `${recs.length} ${recs.length === 1 ? 'item' : 'items'}` : '';
    for (const [list, empty, label] of [['#libList', '#libEmpty', '#libCount'], ['#libListAll', '#libEmptyAll', '#libCountAll']]) {
      $(list).innerHTML = rows;
      $(empty).hidden = recs.length > 0;
      setText($(label), count);
    }
    renderStorageNote();
  }
  function updateLibRow(rec) {
    if (rec.remote) { updateEpisodeRows(rec); return; }
    const lis = $$(`.files-list .lib-item[data-key="${CSS.escape(rec.key)}"]`);
    if (!lis.length) { renderLibrary(); return; }
    const pct = rec.finished ? 100 : (rec.duration ? clamp((rec.position / rec.duration) * 100, 0, 100) : 0);
    const status = rec.finished ? 'Finished' : rec.duration && rec.position > 1 ? `${fmtDur((rec.duration - rec.position) / (rec.rate || 1))} left` : fmtDur(rec.duration);
    for (const li of lis) {
      $('.lib-progress i', li).style.transform = `scaleX(${pct / 100})`;
      setText($('.lib-status', li), status);
    }
  }

  async function renderStorageNote() {
    const est = S.offlineKeys.size ? await Store.estimate() : null;
    const base = 'Files play locally and are never uploaded.';
    const extra = est && est.usage ? ` ${S.offlineKeys.size} kept on this device (${fmtSize(est.usage)} used).` : '';
    setText($('#storageNote'), base + extra);
    setText($('#settingsStorage'), est && est.quota ? `Storage: ${fmtSize(est.usage)} of ${fmtSize(est.quota)} available to this app.` : '');
  }

  function pickFor(rec) {
    toast(`Choose “${rec.name}” to continue where you left off`, null, null, 5000);
    openPicker();
  }

  function openRecord(key) {
    const rec = Store.get(key);
    if (!rec) return;
    if (rec.remote) {
      const found = KikiPods.findEpisode(rec.remote.pod, rec.remote.ep);
      if (found && found.pod) playEpisode(found.ep, found.pod);
      return;
    }
    if (S.rec && S.rec.key === key) { expandPlayer(); return; }
    const qi = S.queue.findIndex((e) => e.key === key);
    if (qi >= 0) { loadEntry(qi); expandPlayer(); return; }

    if (S.offlineKeys.has(key)) {
      Store.getFile(key).then((f) => {
        if (!f) { pickFor(rec); return; }
        S.queue = [{ file: f, key, name: f.name || rec.name, subFiles: [] }];
        loadEntry(0);
        expandPlayer();
      }).catch(() => pickFor(rec));
      return;
    }
    if (S.handleKeys.has(key) && window.showOpenFilePicker) {
      Store.getHandle(key).then(async (h) => {
        if (!h) { pickFor(rec); return; }
        let perm = await h.queryPermission({ mode: 'read' });
        if (perm !== 'granted') perm = await h.requestPermission({ mode: 'read' });
        if (perm !== 'granted') { pickFor(rec); return; }
        const f = await h.getFile();
        S.queue = [{ file: f, key: keyOf(f), name: f.name, handle: h, subFiles: [] }];
        loadEntry(0);
        expandPlayer();
      }).catch(() => pickFor(rec));
      return;
    }
    pickFor(rec);
  }

  let pendingRemoval = null;
  function removeRecord(key) {
    const rec = Store.get(key);
    if (!rec) return;
    if (pendingRemoval) pendingRemoval.commit();
    const lis = $$(`.files-list .lib-item[data-key="${CSS.escape(key)}"]`);
    lis.forEach((li) => { li.hidden = true; });
    const timer = setTimeout(() => commit(), 5000);
    function commit() {
      clearTimeout(timer);
      pendingRemoval = null;
      Store.remove(key);
      S.offlineKeys.delete(key);
      S.handleKeys.delete(key);
      renderLibrary();
    }
    pendingRemoval = { commit };
    toast(`Removed “${rec.title || rec.name}”`, 'Undo', () => {
      clearTimeout(timer);
      pendingRemoval = null;
      lis.forEach((li) => { li.hidden = false; });
    }, 5000);
  }

  async function saveOffline(silent) {
    if (!S.rec || !S.entry) return;
    const key = S.rec.key;
    if (!silent) toast('Saving to this device…', null, null, 60000);
    await Store.persist();
    try {
      await Store.putFile(key, S.entry.file);
      S.offlineKeys.add(key);
      if (!silent) toast('Saved. Reopen it from your library anytime.');
    } catch (e) {
      toast('Not enough storage to keep this file on the device.');
    }
    renderLibrary();
    updateMoreSheet();
  }
  async function toggleOffline() {
    if (!S.rec) return;
    if (S.offlineKeys.has(S.rec.key)) {
      await Store.delFile(S.rec.key);
      S.offlineKeys.delete(S.rec.key);
      toast('Removed the stored copy. Progress is kept.');
      renderLibrary();
      updateMoreSheet();
    } else {
      saveOffline(false);
    }
  }

  /* ======================= Mobile player sheet ======================= */
  function expandPlayer() {
    if (!isNarrow() || document.body.classList.contains('player-open')) return;
    document.body.classList.add('player-open');
    try { history.pushState({ kikiPlayer: 1 }, ''); } catch (e) { /* ignore */ }
  }
  function collapsePlayer(fromPop) {
    if (!document.body.classList.contains('player-open')) return;
    document.body.classList.remove('player-open');
    if (!fromPop && history.state && history.state.kikiPlayer) history.back();
  }
  window.addEventListener('popstate', () => {
    if (openSheetEl) { closeSheet(); return; }
    if (S.pseudoFs) { exitFs(); return; }
    collapsePlayer(true);
  });

  /* ======================= Sheets ======================= */
  let openSheetEl = null;
  const backdrop = $('#backdrop');
  function openSheet(id) {
    if (openSheetEl) closeSheet(true);
    const el = $('#' + id);
    el.hidden = false;
    backdrop.hidden = false;
    document.body.classList.add('sheet-open');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (openSheetEl !== el) return; // closed again before it finished opening
      el.classList.add('open');
      backdrop.classList.add('open');
    }));
    openSheetEl = el;
    if (stage.classList.contains('fs')) showOverlay(true);
  }
  function closeSheet(immediate) {
    if (!openSheetEl) return;
    const el = openSheetEl;
    openSheetEl = null;
    el.classList.remove('open');
    document.body.classList.remove('sheet-open');
    if (immediate) { el.hidden = true; return; }
    backdrop.classList.remove('open');
    setTimeout(() => {
      if (!el.classList.contains('open')) el.hidden = true;
      if (!openSheetEl) backdrop.hidden = true;
    }, 260);
    if (isFs()) showOverlay();
  }
  backdrop.addEventListener('click', () => closeSheet());
  $$('.sheet').forEach((sh) => {
    // Swipe down on the grip/header to dismiss.
    let y0 = null;
    sh.addEventListener('touchstart', (e) => { if (sh.scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
    sh.addEventListener('touchmove', (e) => {
      if (y0 == null) return;
      const dy = e.touches[0].clientY - y0;
      if (dy > 0 && sh.scrollTop <= 0) sh.style.transform = `translateY(${dy}px)`;
    }, { passive: true });
    sh.addEventListener('touchend', (e) => {
      if (y0 == null) return;
      const dy = e.changedTouches[0].clientY - y0;
      y0 = null;
      sh.style.transform = '';
      if (dy > 90) closeSheet();
    });
  });

  function updateMoreSheet() {
    if (!S.rec) return;
    const r = S.rec;
    const dur = finite(M.duration) || r.duration;
    const kind = S.kind === 'video' ? (V.videoWidth ? `Video ${V.videoWidth}×${V.videoHeight}` : 'Video') : 'Audio';
    $('#fileInfo').innerHTML = `
      <div class="fi-art" style="${S.artwork ? `background-image:url('${S.artwork}')` : ''}"></div>
      <div class="fi-text">
        <strong dir="auto">${esc(S.title)}</strong>
        <span dir="auto">${esc(S.entry && S.entry.remote ? S.entry.pod.title : r.name)}</span>
        <span>${S.entry && S.entry.remote ? 'Podcast episode · streaming' : `${kind} · ${fmtSize(r.size)}`}${dur ? ' · ' + fmtDur(dur) : ''}${S.chapters.length ? ` · ${S.chapters.length} chapters` : ''}</span>
      </div>`;
    setText($('#offlineLabel'), S.offlineKeys.has(r.key) ? 'Remove stored copy from this device' : 'Keep on this device');
    const offBtn = $('#offlineLabel').closest('[data-act]');
    if (offBtn) offBtn.hidden = !!(S.entry && S.entry.remote);
    $('#clearChapItem').hidden = !(r.chapters && r.chapters.length);
  }

  function buildMenus() {
    $('#speedChips').innerHTML = [0.75, 1, 1.1, 1.2, 1.25, 1.5, 1.75, 2, 2.5, 3]
      .map((v) => `<button type="button" class="chip" data-v="${v}">${v}×</button>`).join('');
  }

  /* ======================= Toast ======================= */
  let toastTimer = 0;
  function toast(text, actionLabel, action, ms) {
    const el = $('#toast');
    $('#toastText').textContent = text;
    const btn = $('#toastAction');
    if (actionLabel) {
      btn.hidden = false;
      btn.textContent = actionLabel;
      btn.onclick = () => { el.classList.remove('show'); action && action(); };
    } else {
      btn.hidden = true;
      btn.onclick = null;
    }
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms || 3200);
  }

  /* ======================= Wiring ======================= */
  function on(sel, ev, fn) { const el = $(sel); if (el) el.addEventListener(ev, fn); }

  on('#btnOpen', 'click', openPicker);
  on('#btnSettings', 'click', () => { applySettings(); renderStorageNote(); openSheet('sheetSettings'); });
  on('#btnPlay', 'click', togglePlay);
  on('#miniPlay', 'click', togglePlay);
  on('#ovPlay', 'click', () => { togglePlay(); showOverlay(); });
  on('#btnBack', 'click', () => skip(-settings.skipBack));
  on('#btnFwd', 'click', () => skip(settings.skipFwd));
  on('#miniFwd', 'click', () => skip(settings.skipFwd));
  on('#ovBack', 'click', () => { skip(-settings.skipBack); showOverlay(); });
  on('#ovFwd', 'click', () => { skip(settings.skipFwd); showOverlay(); });
  on('#btnPrevCh', 'click', prevChapter);
  on('#btnNextCh', 'click', nextChapter);
  on('#btnSpeed', 'click', () => openSheet('sheetSpeed'));
  on('#ovSpeed', 'click', () => openSheet('sheetSpeed'));
  on('#btnCc', 'click', () => { renderSubsMenu(); openSheet('sheetSubs'); });
  on('#ovCc', 'click', () => { renderSubsMenu(); openSheet('sheetSubs'); });
  on('#ovChapters', 'click', () => openSheet('sheetChapters'));
  on('#btnFs', 'click', toggleFs);
  on('#btnStageFs', 'click', toggleFs);
  on('#ovFs', 'click', exitFs);
  on('#ovExit', 'click', exitFs);
  on('#btnPip', 'click', togglePip);
  on('#btnMore', 'click', () => { updateMoreSheet(); openSheet('sheetMore'); });
  on('#btnCollapse', 'click', () => collapsePlayer(false));
  on('#miniOpen', 'click', expandPlayer);
  on('#abAction', 'click', () => {
    if (S.bannerAct === 'remux') startRemux(S.loadToken, S.pendingSeek != null ? S.pendingSeek : (M.currentTime || 0), true);
    else if (S.bannerAct === 'sound-only') { S.bannerAct = null; S.cvMode = 'audio'; S.cvTrack = S.meta ? defaultAudioIndex(S.meta) : 0; runConversion(); }
    else openConvertSheet('audio');
  });
  on('#abClose', 'click', () => { $('#audioBanner').hidden = true; });
  on('#cvStart', 'click', runConversion);
  on('#cvCancel', 'click', () => {
    if (KikiConvert.busy) { KikiConvert.cancel(); toast('Conversion stopped'); }
    closeSheet();
  });
  on('#cvTracks', 'click', (e) => {
    const b = e.target.closest('[data-cv-track]');
    if (!b) return;
    S.cvTrack = +b.dataset.cvTrack;
    $$('#cvTracks .menu-item').forEach((x) => x.classList.toggle('on', x === b));
  });

  on('#speedRange', 'input', (e) => setRate(+e.target.value));
  on('#speedChips', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b) setRate(+b.dataset.v); });
  $$('[data-speed-step]').forEach((b) => b.addEventListener('click', () => setRate(S.rate + +b.dataset.speedStep)));

  on('#subsMenu', 'click', (e) => {
    const b = e.target.closest('[data-sub]');
    if (!b) return;
    selectSub(+b.dataset.sub);
  });
  $$('[data-sub-offset]').forEach((b) => b.addEventListener('click', () => changeSubOffset(+b.dataset.subOffset)));
  on('#subSizeSeg', 'click', (e) => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    settings.subSize = +b.dataset.v;
    saveSettings();
  });

  on('#subInput', 'change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f && S.entry) await addSubtitleFile(f, true);
  });
  on('#chapInput', 'change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f && S.entry) await importChapterFile(f);
  });

  on('#pasteApply', 'click', () => {
    const list = Meta.parseChapterText($('#pasteArea').value);
    if (!list.length) { toast('No timestamps found. Use lines like “00:12:30 Title”.'); return; }
    closeSheet();
    setImportedChapters(list, 'added');
  });

  // Generic actions (menus, empty states, library).
  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close]');
    if (closer) { closeSheet(); return; }
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    switch (act) {
      case 'load-subs': closeSheet(); $('#subInput').click(); break;
      case 'extract-subs':
        if (KikiConvert.busy) { toast('Already converting — subtitles are included'); break; }
        openConvertSheet('subs');
        break;
      case 'import-chapters': closeSheet(); $('#chapInput').click(); break;
      case 'paste-chapters': $('#pasteArea').value = ''; openSheet('sheetPaste'); setTimeout(() => $('#pasteArea').focus(), 250); break;
      case 'clear-chapters':
        if (S.rec) { S.rec.chapters = null; Store.put(S.rec); S.chapSig = null; finalizeChapters(); renderChapters(); toast('Imported chapters removed'); }
        closeSheet();
        break;
      case 'toggle-offline': closeSheet(); toggleOffline(); break;
      case 'chapter': {
        const c = S.chapters[+el.dataset.i];
        if (c) { seek(c.start); if (!S.intendPlay) play(); }
        if (el.closest('#sheetChapters')) closeSheet();
        break;
      }
      case 'open': openRecord(el.closest('[data-key]').dataset.key); break;
      case 'ep-play': {
        const row = el.closest('[data-ep]');
        const found = epLookup(row.dataset.pod, row.dataset.ep);
        if (found) playEpisode(found.ep, found.pod);
        break;
      }
      case 'ep-dismiss': KikiPods.dismiss(el.closest('[data-ep]').dataset.ep); renderInbox(); break;
      case 'pod-open': {
        const row = el.closest('[data-pod]');
        openPodcast(row.dataset.pod, S.podResults && S.podResults.find((p) => p.id === row.dataset.pod));
        break;
      }
      case 'remove': removeRecord(el.closest('[data-key]').dataset.key); break;
      case 'clear-library':
        closeSheet();
        Store.clearAll().then(() => {
          S.offlineKeys.clear();
          S.handleKeys.clear();
          renderLibrary();
          toast('Library cleared');
        });
        break;
      default: break;
    }
  });


  // Settings controls.
  $$('#sheetSettings [data-setting]').forEach((el) => {
    const k = el.dataset.setting;
    if (el.type === 'checkbox') {
      el.addEventListener('change', () => { settings[k] = el.checked; saveSettings(); });
    } else {
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-v]');
        if (!b) return;
        const v = b.dataset.v;
        settings[k] = isNaN(+v) ? v : +v;
        saveSettings();
      });
    }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applySettings);

  /* ---------- Keyboard ---------- */
  document.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (openSheetEl) closeSheet();
      else if (S.pseudoFs) exitFs();
      else collapsePlayer(false);
      return;
    }
    if (!S.entry) return;
    const onSlider = e.target.closest && e.target.closest('[role="slider"]');
    const onButton = e.target.closest && e.target.closest('button');
    let handled = true;
    switch (e.key) {
      case ' ': case 'k': case 'K':
        if (onButton && e.key === ' ') { handled = false; break; }
        togglePlay();
        break;
      case 'ArrowLeft': case 'j': case 'J':
        if (onSlider) { handled = false; break; }
        if (e.shiftKey) prevChapter(); else skip(-settings.skipBack);
        break;
      case 'ArrowRight': case 'l': case 'L':
        if (onSlider) { handled = false; break; }
        if (e.shiftKey) nextChapter(); else skip(settings.skipFwd);
        break;
      case '[': setRate(S.rate - 0.1); toast(`Speed ${S.rate}×`); break;
      case ']': setRate(S.rate + 0.1); toast(`Speed ${S.rate}×`); break;
      case 'f': case 'F': if (S.kind === 'video') toggleFs(); else handled = false; break;
      case 'c': case 'C':
        if (S.kind !== 'video') { handled = false; break; }
        if (S.subs.length) selectSub(S.subSel >= 0 ? -1 : 0);
        else toast('No subtitles loaded');
        break;
      case 'm': case 'M': M.muted = !M.muted; toast(M.muted ? 'Muted' : 'Sound on'); break;
      default: handled = false;
    }
    if (handled) e.preventDefault();
  });

  /* ---------- Drag & drop ---------- */
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  document.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; dragDepth++; $('#dropHint').hidden = false; });
  document.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropHint').hidden = true; });
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('#dropHint').hidden = true;
    const files = Array.from(e.dataTransfer.files);
    const items = Array.from(e.dataTransfer.items || []).filter((it) => it.kind === 'file');
    const handlePromises = items.map((it) => (it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : Promise.resolve(null)));
    Promise.all(handlePromises).then((handles) => {
      handleFiles(files, handles.length === files.length ? handles : []);
    });
  });

  /* ---------- Files opened from the OS (installed PWA, Chromium) ---------- */
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files || !params.files.length) return;
      const files = await Promise.all(params.files.map((h) => h.getFile()));
      handleFiles(files, params.files);
    });
  }

  /* ======================= Podcasts ======================= */
  // Episodes stream from their URL through the same player (resume, speed, lock screen…).
  function playEpisode(ep, pod) {
    if (!ep || !ep.url) { toast('This episode has no audio link.'); return; }
    if (S.rec && S.rec.key === 'ep:' + ep.id) { expandPlayer(); return; }
    S.queue = [{
      remote: true, key: 'ep:' + ep.id, name: ep.title, url: ep.url, kind: ep.video ? 'video' : 'audio',
      title: ep.title, artist: pod.title, album: '', artwork: ep.art || pod.art, ep, pod, subFiles: [],
    }];
    loadEntry(0);
    expandPlayer();
  }

  // Episode/show lookups for rows rendered from search results or an open show sheet.
  function epLookup(podId, epId) {
    if (S.podView && S.podView.podcast.id === podId) {
      const ep = S.podView.episodes.find((e) => e.id === epId);
      if (ep) return { ep, pod: S.podView.podcast };
    }
    const f = KikiPods.findEpisode(podId, epId);
    return f && f.pod ? f : null;
  }

  function fmtDate(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const days = Math.floor((Date.now() - ms) / 864e5);
    if (days < 1 && d.getDate() === new Date().getDate()) return 'Today';
    if (days < 2) return 'Yesterday';
    if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }

  function episodeRowHtml(ep, pod, opts) {
    const rec = Store.get('ep:' + ep.id);
    const dur = (rec && rec.duration) || ep.dur;
    let status = dur ? fmtDur(dur) : '';
    let pct = 0;
    if (rec && rec.finished) { status = 'Played'; pct = 100; }
    else if (rec && dur && rec.position > 1) { status = `${fmtDur((dur - rec.position) / (rec.rate || 1))} left`; pct = clamp(rec.position / dur * 100, 0, 100); }
    const current = S.rec && S.rec.key === 'ep:' + ep.id;
    const meta = [opts.showPod ? pod.title : '', fmtDate(ep.date), status].filter(Boolean).join(' · ');
    return `
      <li class="lib-item ep-item ${current ? 'current' : ''} ${rec && rec.finished ? 'played' : ''}" data-ep="${esc(ep.id)}" data-pod="${esc(pod.id)}">
        <button class="lib-open" type="button" data-act="ep-play">
          ${opts.art ? `<span class="lib-thumb" style="background-image:url('${esc(ep.art || pod.art)}')"></span>` : ''}
          <span class="lib-text">
            <span class="lib-title ep-title" dir="auto">${esc(ep.title)}</span>
            ${opts.desc && ep.desc ? `<span class="ep-desc" dir="auto">${esc(ep.desc)}</span>` : ''}
            <span class="lib-meta"><svg><use href="#${ep.video ? 'i-film' : 'i-podcast'}"/></svg><span class="lib-status">${esc(meta)}</span></span>
            ${pct ? `<span class="lib-progress"><i style="transform:scaleX(${pct / 100})"></i></span>` : ''}
          </span>
        </button>
        ${opts.dismiss ? '<button class="icon-btn sm lib-del" type="button" data-act="ep-dismiss" aria-label="Remove from inbox"><svg><use href="#i-x"/></svg></button>' : ''}
      </li>`;
  }

  function podRowHtml(p, sub) {
    return `
      <li class="lib-item" data-pod="${esc(p.id)}">
        <button class="lib-open" type="button" data-act="pod-open">
          <span class="lib-thumb" style="${p.art ? `background-image:url('${esc(p.art)}')` : ''}"></span>
          <span class="lib-text">
            <span class="lib-title" dir="auto">${esc(p.title)}</span>
            <span class="lib-meta"><span class="lib-status" dir="auto">${esc(sub)}</span></span>
          </span>
        </button>
      </li>`;
  }

  // Refresh the rows of one episode (progress, "left", current) wherever it's listed.
  function updateEpisodeRows(rec) {
    const id = rec.remote.ep;
    for (const li of $$(`.ep-item[data-ep="${CSS.escape(id)}"]`)) {
      const found = epLookup(li.dataset.pod, id);
      if (!found) continue;
      const inInbox = !!li.closest('#inboxList');
      li.outerHTML = episodeRowHtml(found.ep, found.pod, inInbox ? { art: true, showPod: true, dismiss: true } : { desc: true });
    }
  }

  function renderInbox() {
    const items = KikiPods.inboxItems();
    $('#inboxList').innerHTML = items.map(({ ep, pod }) => episodeRowHtml(ep, pod, { art: true, showPod: true, dismiss: true })).join('');
    $('#inboxEmpty').hidden = items.length > 0;
    const following = KikiPods.followed().length;
    setText($('#inboxEmptyTitle'), following ? 'You’re all caught up.' : 'No new episodes.');
    setText($('#inboxEmptyText'), following
      ? 'New episodes from the shows you follow show up here.'
      : 'Follow shows in the Podcasts tab and their new episodes show up here.');
    const last = KikiPods.lastChecked();
    setText($('#inboxNote'), following && last ? `Checked ${fmtDate(last) === 'Today' ? 'at ' + new Date(last).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : fmtDate(last)}. New episodes are checked each time you open Kiki.` : '');
    const badge = $('#inboxCount');
    badge.hidden = !items.length;
    setText(badge, items.length > 99 ? '99+' : String(items.length));
    try { if (navigator.setAppBadge) (items.length ? navigator.setAppBadge(items.length) : navigator.clearAppBadge()).catch(() => {}); } catch (e) { /* ignore */ }
  }

  function renderPods() {
    const pods = KikiPods.followed();
    $('#podList').innerHTML = pods.map((p) => {
      const n = KikiPods.inbox().filter((x) => x.pod === p.id).length;
      return podRowHtml(p, [p.author, n ? `${n} new` : ''].filter(Boolean).join(' · '));
    }).join('');
    $('#podEmpty').hidden = pods.length > 0;
    setText($('#podCount'), pods.length ? String(pods.length) : '');
  }

  async function runPodSearch(term) {
    $('#podResultsWrap').hidden = false;
    $('#podFollowWrap').hidden = true;
    $('#podResults').innerHTML = '';
    const note = $('#podResultsNote');
    note.hidden = false;
    setText(note, 'Searching…');
    const token = (S.podSearchToken = (S.podSearchToken || 0) + 1);
    try {
      const list = await KikiPods.search(term);
      if (token !== S.podSearchToken) return;
      S.podResults = list;
      $('#podResults').innerHTML = list.map((p) => podRowHtml(p, [p.author, p.genre].filter(Boolean).join(' · '))).join('');
      note.hidden = list.length > 0;
      setText(note, `No shows found for “${term}”.`);
    } catch (e) {
      if (token === S.podSearchToken) setText(note, e.message);
    }
  }
  function closePodSearch() {
    S.podSearchToken = (S.podSearchToken || 0) + 1;
    $('#podResultsWrap').hidden = true;
    $('#podFollowWrap').hidden = false;
    $('#podQuery').value = '';
  }

  async function openPodcast(id, hint) {
    const cachedPod = KikiPods.followed().find((p) => p.id === id) || hint || { id, title: '', author: '', art: '' };
    const cachedEps = KikiPods.cachedEpisodes(id);
    S.podView = { podcast: cachedPod, episodes: cachedEps };
    const paint = () => {
      const { podcast, episodes } = S.podView;
      $('#pdArt').src = podcast.art || '';
      $('#pdArt').hidden = !podcast.art;
      setText($('#pdTitle'), podcast.title);
      setText($('#pdAuthor'), podcast.author);
      const following = KikiPods.isFollowing(id);
      const btn = $('#pdFollow');
      btn.textContent = following ? 'Following' : 'Follow';
      btn.classList.toggle('following', following);
      $('#pdEpisodes').innerHTML = episodes.map((ep) => episodeRowHtml(ep, podcast, { desc: true })).join('');
    };
    paint();
    setText($('#pdStatus'), cachedEps.length ? '' : 'Loading episodes…');
    openSheet('sheetPodcast');
    try {
      const fresh = await KikiPods.lookup(id, 100);
      if (!S.podView || S.podView.podcast.id !== id) return;
      S.podView = { podcast: Object.assign({}, cachedPod, fresh.podcast), episodes: fresh.episodes };
      paint();
      setText($('#pdStatus'), fresh.episodes.length ? (fresh.episodes.length >= 100 ? 'Showing the latest 100 episodes.' : '') : 'No episodes available.');
    } catch (e) {
      setText($('#pdStatus'), cachedEps.length ? '' : e.message);
    }
  }

  // A show from an RSS link: read the feed, then the usual show sheet (with Follow).
  async function openFeed(link, errorEl) {
    const btn = $('#feedAdd');
    btn.disabled = true;
    btn.textContent = 'Reading…';
    if (!errorEl) toast('Reading the feed…', null, null, 15000);
    try {
      const { podcast } = await KikiPods.fetchFeed(link);
      $('#toast').classList.remove('show');
      $('#podQuery').value = '';
      openPodcast(podcast.id, podcast);
    } catch (e) {
      if (errorEl) { errorEl.textContent = e.message; errorEl.hidden = false; }
      else toast(e.message, null, null, 9000);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Add';
    }
  }

  function toggleFollow() {
    const v = S.podView;
    if (!v) return;
    const id = v.podcast.id;
    if (KikiPods.isFollowing(id)) {
      KikiPods.unfollow(id);
      toast(`Unfollowed “${v.podcast.title}”`);
    } else {
      if (!v.episodes.length) { toast('Wait for the episodes to load, then try again.'); return; }
      KikiPods.follow(v.podcast, v.episodes);
      toast(`Following “${v.podcast.title}”. Its latest episode is in your Inbox.`);
    }
    $('#pdFollow').textContent = KikiPods.isFollowing(id) ? 'Following' : 'Follow';
    $('#pdFollow').classList.toggle('following', KikiPods.isFollowing(id));
    renderPods();
    renderInbox();
  }

  // New episodes: checked on open, when the app comes back to the front, and every 30 min.
  async function checkEpisodes(manual) {
    if (!KikiPods.followed().length) { if (manual) toast('Follow a show first.'); return; }
    const btn = $('#inboxRefresh');
    btn.classList.add('spinning');
    try {
      const added = await KikiPods.refresh(manual);
      renderInbox();
      renderPods();
      if (added) toast(`${added} new episode${added > 1 ? 's' : ''} in your Inbox`);
      else if (manual) toast('No new episodes.');
    } catch (e) {
      if (manual) toast(e.message);
    } finally {
      btn.classList.remove('spinning');
    }
  }

  function setLibTab(name) {
    if (name !== 'pods' && name !== 'files') name = 'inbox';
    S.libTab = name;
    for (const t of $$('.lib-tab')) {
      const on = t.dataset.libTab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on);
    }
    for (const p of $$('.lib-pane')) p.hidden = p.dataset.pane !== name;
    document.body.classList.toggle('tab-home', name !== 'pods'); // "+" on Inbox and Files
    if (settings.libTab !== name) { settings.libTab = name; Store.saveSettings(settings); }
  }

  $$('.lib-tab').forEach((t) => t.addEventListener('click', () => setLibTab(t.dataset.libTab)));
  on('#podSearch', 'submit', (e) => {
    e.preventDefault();
    const q = $('#podQuery').value.trim();
    if (!q) return;
    $('#podQuery').blur();
    if (KikiPods.looksLikeFeed(q)) openFeed(q, null);
    else runPodSearch(q);
  });
  on('#podAddFeed', 'click', () => {
    $('#feedUrl').value = '';
    $('#feedError').hidden = true;
    openSheet('sheetFeed');
    setTimeout(() => $('#feedUrl').focus(), 250);
  });
  on('#feedForm', 'submit', (e) => {
    e.preventDefault();
    const url = $('#feedUrl').value.trim();
    if (url) openFeed(url, $('#feedError'));
  });
  on('#podResultsClose', 'click', closePodSearch);
  on('#pdFollow', 'click', toggleFollow);
  on('#inboxRefresh', 'click', () => checkEpisodes(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkEpisodes(false); });
  setInterval(() => { if (!document.hidden) checkEpisodes(false); }, 30 * 60 * 1000);

  /* ======================= Init ======================= */
  function init() {
    buildMenus();
    applySettings();
    setRate(settings.lastRate || 1, false);
    renderLibrary();
    renderInbox();
    renderPods();
    setLibTab(settings.libTab || 'inbox');
    setTimeout(() => checkEpisodes(false), 1200);
    renderChapters();
    renderSubsMenu();
    updatePlayState();
    Promise.all([Store.offlineKeys(), Store.handleKeys()]).then(([off, hk]) => {
      (off || []).forEach((k) => S.offlineKeys.add(k));
      (hk || []).forEach((k) => S.handleKeys.add(k));
      renderLibrary();
    });
    KikiConvert.isCached().then((c) => { S.cvCached = c; });
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
  init();

  // Expose a tiny hook for debugging in the console.
  window.kiki = { S, get media() { return M; }, Store };
})();
