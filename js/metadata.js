/* Kiki Player — reads tags, cover art and chapters straight from local files.
 *  - MP3:  ID3v2.2/2.3/2.4 (title, artist, album, APIC cover, CHAP chapters)
 *  - MP4/M4A/M4B/MOV: iTunes ilst tags, covr, Nero "chpl" chapters and QuickTime chapter tracks
 *  - Text chapter lists (timestamps, WebVTT, ffmetadata, OGM, Podcasting 2.0 JSON)
 * Only small slices of the file are read, so it is cheap even for multi-GB files.
 */
(function (global) {
  'use strict';

  const utf8 = new TextDecoder('utf-8');
  const latin1 = new TextDecoder('windows-1252');
  const utf16le = new TextDecoder('utf-16le');
  const utf16be = new TextDecoder('utf-16be');

  async function readBytes(file, start, length) {
    const end = Math.min(file.size, start + length);
    if (start >= end) return new Uint8Array(0);
    return new Uint8Array(await file.slice(start, end).arrayBuffer());
  }

  const u16 = (b, p) => (b[p] << 8) | b[p + 1];
  const u32 = (b, p) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
  const u64 = (b, p) => u32(b, p) * 4294967296 + u32(b, p + 4);
  const syncsafe = (b, p) => ((b[p] & 0x7f) << 21) | ((b[p + 1] & 0x7f) << 14) | ((b[p + 2] & 0x7f) << 7) | (b[p + 3] & 0x7f);
  const ascii = (b, p, n) => { let s = ''; for (let i = 0; i < n && p + i < b.length; i++) s += String.fromCharCode(b[p + i]); return s; };

  function clean(s) {
    return (s || '').replace(/\u0000+$/g, '').replace(/\u0000/g, ' / ').trim();
  }

  /* ================= ID3v2 ================= */

  function unsync(buf) {
    const out = new Uint8Array(buf.length);
    let j = 0;
    for (let i = 0; i < buf.length; i++) {
      out[j++] = buf[i];
      if (buf[i] === 0xff && buf[i + 1] === 0x00) i++;
    }
    return out.subarray(0, j);
  }

  function decodeText(enc, bytes) {
    if (!bytes || !bytes.length) return '';
    switch (enc) {
      case 0: return clean(latin1.decode(bytes));
      case 1: {
        if (bytes[0] === 0xfe && bytes[1] === 0xff) return clean(utf16be.decode(bytes.subarray(2)));
        if (bytes[0] === 0xff && bytes[1] === 0xfe) return clean(utf16le.decode(bytes.subarray(2)));
        return clean(utf16le.decode(bytes));
      }
      case 2: return clean(utf16be.decode(bytes));
      default: return clean(utf8.decode(bytes));
    }
  }

  // Find the end of a terminated string starting at p. Returns {end, next}.
  function termEnd(b, p, enc) {
    if (enc === 1 || enc === 2) {
      for (let i = p; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return { end: i, next: i + 2 };
    } else {
      for (let i = p; i < b.length; i++) if (b[i] === 0) return { end: i, next: i + 1 };
    }
    return { end: b.length, next: b.length };
  }

  function id3Frames(buf, pos, end, ver) {
    const frames = [];
    const hdr = ver === 2 ? 6 : 10;
    while (pos + hdr <= end) {
      let id, size, f2 = 0;
      if (ver === 2) {
        id = ascii(buf, pos, 3);
        size = (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5];
      } else {
        id = ascii(buf, pos, 4);
        size = ver === 4 ? syncsafe(buf, pos + 4) : u32(buf, pos + 4);
        f2 = buf[pos + 9];
      }
      if (!/^[A-Z0-9]{3,4}$/.test(id) || size <= 0) break;
      pos += hdr;
      if (pos + size > end) size = end - pos;
      let data = buf.subarray(pos, pos + size);
      pos += size;
      if (ver === 3) {
        if (f2 & 0xc0) continue; // compressed / encrypted
        if (f2 & 0x20) data = data.subarray(1); // grouping id
      } else if (ver === 4) {
        if (f2 & 0x0c) continue; // compressed / encrypted
        if (f2 & 0x40) data = data.subarray(1);
        if (f2 & 0x01) data = data.subarray(4);
        if (f2 & 0x02) data = unsync(data);
      }
      frames.push({ id, data });
    }
    return frames;
  }

  function parsePicture(d, ver) {
    const enc = d[0];
    let p, mime;
    if (ver === 2) {
      const fmt = ascii(d, 1, 3).toUpperCase();
      mime = fmt === 'PNG' ? 'image/png' : 'image/jpeg';
      p = 4;
    } else {
      const e = d.indexOf(0, 1);
      if (e < 0) return null;
      mime = ascii(d, 1, e - 1).toLowerCase() || 'image/jpeg';
      p = e + 1;
    }
    const picType = d[p];
    p = termEnd(d, p + 1, enc).next;
    if (!mime.includes('/')) mime = 'image/' + mime;
    if (mime === 'image/jpg') mime = 'image/jpeg';
    const data = d.subarray(p);
    if (data.length < 16) return null;
    return { type: picType, blob: new Blob([data], { type: mime }) };
  }

  async function parseID3(file, out) {
    const head = await readBytes(file, 0, 10);
    if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') return false;
    const ver = head[3];
    const flags = head[5];
    const size = syncsafe(head, 6);
    if (ver < 2 || ver > 4 || size > 128 * 1024 * 1024) return false;
    let tag = await readBytes(file, 10, size);
    if ((flags & 0x80) && ver < 4) tag = unsync(tag);
    let pos = 0;
    if (flags & 0x40 && ver > 2) pos = ver === 3 ? u32(tag, 0) + 4 : syncsafe(tag, 0);

    const pics = [];
    const textOf = (f) => decodeText(f.data[0], f.data.subarray(1));
    for (const f of id3Frames(tag, pos, tag.length, ver)) {
      switch (f.id) {
        case 'TIT2': case 'TT2': out.title = out.title || textOf(f); break;
        case 'TPE1': case 'TP1': out.artist = out.artist || textOf(f); break;
        case 'TPE2': case 'TP2': out.albumArtist = out.albumArtist || textOf(f); break;
        case 'TALB': case 'TAL': out.album = out.album || textOf(f); break;
        case 'APIC': case 'PIC': { const pic = parsePicture(f.data, ver); if (pic) pics.push(pic); break; }
        case 'CHAP': {
          const d = f.data;
          const e = d.indexOf(0);
          if (e < 0 || e + 17 > d.length) break;
          const p = e + 1;
          const start = u32(d, p) / 1000;
          const endMs = u32(d, p + 4);
          let title = '';
          for (const sf of id3Frames(d, p + 16, d.length, ver)) {
            if (sf.id === 'TIT2') { title = textOf(sf); break; }
            if (sf.id === 'TIT3' && !title) title = textOf(sf);
          }
          out.chapters.push({ start, end: endMs === 0xffffffff ? null : endMs / 1000, title });
          break;
        }
        default: break;
      }
    }
    if (pics.length) out.cover = (pics.find((p) => p.type === 3) || pics[0]).blob;
    return true;
  }

  /* ================= MP4 / QuickTime ================= */

  function boxes(b, start, end) {
    const list = [];
    let p = start;
    while (p + 8 <= end) {
      let size = u32(b, p);
      const type = ascii(b, p + 4, 4);
      let hdr = 8;
      if (size === 1) { size = u64(b, p + 8); hdr = 16; }
      else if (size === 0) size = end - p;
      if (size < hdr || p + size > end) break;
      list.push({ type, start: p + hdr, end: p + size });
      p += size;
    }
    return list;
  }
  const child = (b, box, type) => box && boxes(b, box.start, box.end).find((x) => x.type === type);
  function path(b, box, ...types) {
    let cur = box;
    for (const t of types) { cur = child(b, cur, t); if (!cur) return null; }
    return cur;
  }

  function parseIlst(b, meta, out) {
    if (!meta) return;
    // QuickTime 'meta' is a plain box; ISO 'meta' is a full box (4 extra bytes).
    const start = ascii(b, meta.start + 4, 4) === 'hdlr' ? meta.start : meta.start + 4;
    const ilst = boxes(b, start, meta.end).find((x) => x.type === 'ilst');
    if (!ilst) return;
    for (const item of boxes(b, ilst.start, ilst.end)) {
      const data = child(b, item, 'data');
      if (!data || data.end - data.start < 8) continue;
      const kind = u32(b, data.start) & 0xffffff;
      const payload = b.subarray(data.start + 8, data.end);
      const text = () => clean(utf8.decode(payload));
      switch (item.type) {
        case '©nam': out.title = out.title || text(); break;
        case '©ART': out.artist = out.artist || text(); break;
        case 'aART': out.albumArtist = out.albumArtist || text(); break;
        case '©alb': out.album = out.album || text(); break;
        case 'covr':
          if (!out.cover && payload.length > 16) {
            const mime = kind === 14 ? 'image/png' : 'image/jpeg';
            out.cover = new Blob([payload.slice()], { type: mime });
          }
          break;
        default: break;
      }
    }
  }

  function parseChpl(b, chpl) {
    const list = [];
    let p = chpl.start;
    const version = b[p];
    p += 4;
    if (version) p += 4;
    const n = b[p++];
    for (let i = 0; i < n && p + 9 <= chpl.end; i++) {
      const start = u64(b, p) / 1e7;
      p += 8;
      const len = b[p++];
      const title = clean(utf8.decode(b.subarray(p, p + len)));
      p += len;
      list.push({ start, end: null, title });
    }
    return list;
  }

  function fullBoxTable(b, box, entrySize, readEntry) {
    if (!box) return [];
    const count = u32(b, box.start + 4);
    const out = [];
    let p = box.start + 8;
    for (let i = 0; i < count && p + entrySize <= box.end; i++, p += entrySize) out.push(readEntry(p));
    return out;
  }

  async function parseQtChapters(file, b, moov) {
    const traks = boxes(b, moov.start, moov.end).filter((x) => x.type === 'trak');
    const info = traks.map((t) => {
      const tkhd = child(b, t, 'tkhd');
      const v = tkhd ? b[tkhd.start] : 0;
      const id = tkhd ? u32(b, tkhd.start + (v === 1 ? 20 : 12)) : -1;
      const chapIds = [];
      const chap = path(b, t, 'tref', 'chap');
      if (chap) for (let p = chap.start; p + 4 <= chap.end; p += 4) chapIds.push(u32(b, p));
      const mdia = child(b, t, 'mdia');
      const hdlr = child(b, mdia, 'hdlr');
      const handler = hdlr ? ascii(b, hdlr.start + 8, 4) : '';
      return { id, chapIds, handler, mdia };
    });
    const refId = info.flatMap((i) => i.chapIds)[0];
    const ct = refId != null ? info.find((i) => i.id === refId) : null;
    if (!ct || !ct.mdia) return [];

    const mdhd = child(b, ct.mdia, 'mdhd');
    if (!mdhd) return [];
    const mv = b[mdhd.start];
    const timescale = u32(b, mdhd.start + (mv === 1 ? 20 : 12)) || 1;
    const stbl = path(b, ct.mdia, 'minf', 'stbl');
    if (!stbl) return [];

    const stts = fullBoxTable(b, child(b, stbl, 'stts'), 8, (p) => [u32(b, p), u32(b, p + 4)]);
    const stsc = fullBoxTable(b, child(b, stbl, 'stsc'), 12, (p) => ({ first: u32(b, p), spc: u32(b, p + 4) }));
    const stco = child(b, stbl, 'stco');
    const co64 = child(b, stbl, 'co64');
    const chunks = stco ? fullBoxTable(b, stco, 4, (p) => u32(b, p)) : fullBoxTable(b, co64, 8, (p) => u64(b, p));
    const stsz = child(b, stbl, 'stsz');
    if (!stsz || !chunks.length) return [];
    const fixed = u32(b, stsz.start + 4);
    const count = Math.min(u32(b, stsz.start + 8), 5000);
    const sizes = [];
    for (let i = 0; i < count; i++) sizes.push(fixed || u32(b, stsz.start + 12 + i * 4));

    const offsets = [];
    for (let e = 0; e < stsc.length && offsets.length < count; e++) {
      const next = e + 1 < stsc.length ? stsc[e + 1].first : chunks.length + 1;
      for (let c = stsc[e].first; c < next && offsets.length < count; c++) {
        let off = chunks[c - 1];
        for (let s = 0; s < stsc[e].spc && offsets.length < count; s++) {
          offsets.push(off);
          off += sizes[offsets.length - 1];
        }
      }
    }

    const times = [];
    let t = 0;
    for (const [n, delta] of stts) {
      for (let i = 0; i < n && times.length < count; i++) { times.push(t / timescale); t += delta; }
    }

    const list = [];
    const n = Math.min(offsets.length, times.length);
    for (let i = 0; i < n; i += 32) {
      const batch = [];
      for (let j = i; j < Math.min(n, i + 32); j++) {
        batch.push(readBytes(file, offsets[j], Math.min(sizes[j], 2048)).then((d) => {
          if (d.length < 2) return '';
          const len = Math.min(u16(d, 0), d.length - 2);
          const s = d.subarray(2, 2 + len);
          if (s[0] === 0xfe && s[1] === 0xff) return clean(utf16be.decode(s.subarray(2)));
          if (s[0] === 0xff && s[1] === 0xfe) return clean(utf16le.decode(s.subarray(2)));
          return clean(utf8.decode(s));
        }));
      }
      const titles = await Promise.all(batch);
      titles.forEach((title, k) => list.push({ start: times[i + k], end: null, title }));
    }
    return list;
  }

  async function parseMP4(file, out) {
    const first = await readBytes(file, 0, 12);
    const t0 = ascii(first, 4, 4);
    if (!['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'pnot'].includes(t0)) return false;
    let pos = 0;
    let moov = null;
    for (let guard = 0; pos + 8 <= file.size && guard < 1000; guard++) {
      const h = await readBytes(file, pos, 16);
      let size = u32(h, 0);
      const type = ascii(h, 4, 4);
      let hdr = 8;
      if (size === 1) { size = u64(h, 8); hdr = 16; }
      else if (size === 0) size = file.size - pos;
      if (size < hdr) break;
      if (type === 'moov') {
        if (size > 256 * 1024 * 1024) break;
        moov = await readBytes(file, pos, size);
        break;
      }
      pos += size;
    }
    if (!moov) return false;
    const root = boxes(moov, 0, moov.length).find((x) => x.type === 'moov');
    if (!root) return false;

    const udta = child(moov, root, 'udta');
    parseIlst(moov, child(moov, udta, 'meta'), out);
    parseIlst(moov, child(moov, root, 'meta'), out);
    try { mp4Tracks(moov, root, out); out.container = 'mp4'; } catch (e) { /* ignore */ }

    let chapters = [];
    try { chapters = await parseQtChapters(file, moov, root); } catch (e) { console.warn('QT chapters', e); }
    if (!chapters.length) {
      const chpl = child(moov, udta, 'chpl');
      if (chpl) chapters = parseChpl(moov, chpl);
    }
    out.chapters.push(...chapters);
    return true;
  }

  /* ================= Matroska / WebM ================= */

  const MKV = {
    EBML: 0x1a45dfa3, Segment: 0x18538067, Cluster: 0x1f43b675, SeekHead: 0x114d9b74, Seek: 0x4dbb,
    SeekID: 0x53ab, SeekPosition: 0x53ac, Info: 0x1549a966, Title: 0x7ba9, Tracks: 0x1654ae6b,
    TrackEntry: 0xae, TrackType: 0x83, CodecID: 0x86, Language: 0x22b59c, LanguageBCP47: 0x22b59d,
    Name: 0x536e, FlagDefault: 0x88, AudioEl: 0xe1, Channels: 0x9f, Chapters: 0x1043a770,
    EditionEntry: 0x45b9, EditionFlagDefault: 0x45db, ChapterAtom: 0xb6, ChapterTimeStart: 0x91,
    ChapterFlagHidden: 0x98, ChapterDisplay: 0x80, ChapString: 0x85, Attachments: 0x1941a469,
    AttachedFile: 0x61a7, FileName: 0x466e, FileMimeType: 0x4660, FileData: 0x465c,
  };

  function ebmlId(b, p) {
    const first = b[p];
    if (!first) return null;
    let len = 1;
    let mask = 0x80;
    while (len <= 4 && !(first & mask)) { mask >>= 1; len++; }
    if (len > 4 || p + len > b.length) return null;
    let id = 0;
    for (let i = 0; i < len; i++) id = id * 256 + b[p + i];
    return { id, len };
  }
  function ebmlSize(b, p) {
    const first = b[p];
    if (!first) return null;
    let len = 1;
    let mask = 0x80;
    while (!(first & mask)) { mask >>= 1; len++; }
    if (p + len > b.length) return null;
    let val = first & (mask - 1);
    let allOnes = val === mask - 1;
    for (let i = 1; i < len; i++) { val = val * 256 + b[p + i]; if (b[p + i] !== 0xff) allOnes = false; }
    return { val: allOnes ? -1 : val, len };
  }
  function ebmlChildren(b, start, end) {
    const list = [];
    let p = start;
    while (p < end) {
      const id = ebmlId(b, p);
      if (!id) break;
      const sz = ebmlSize(b, p + id.len);
      if (!sz) break;
      const s = p + id.len + sz.len;
      const e = sz.val < 0 ? end : Math.min(end, s + sz.val);
      list.push({ id: id.id, start: s, end: e });
      if (sz.val < 0) break;
      p = s + sz.val;
    }
    return list;
  }
  const ebmlFind = (b, el, id) => el && ebmlChildren(b, el.start, el.end).find((c) => c.id === id);
  function ebmlUint(b, el) { if (!el) return null; let v = 0; for (let i = el.start; i < el.end; i++) v = v * 256 + b[i]; return v; }
  const ebmlStr = (b, el) => (el ? clean(utf8.decode(b.subarray(el.start, el.end))) : '');

  async function parseMKV(file, out) {
    const head = await readBytes(file, 0, 64);
    if (head.length < 16 || u32(head, 0) !== MKV.EBML) return false;
    const hdrSize = ebmlSize(head, 4);
    let p = 4 + hdrSize.len + hdrSize.val;
    const segHead = await readBytes(file, p, 16);
    const segId = ebmlId(segHead, 0);
    if (!segId || segId.id !== MKV.Segment) return false;
    const segSize = ebmlSize(segHead, segId.len);
    const segStart = p + segId.len + segSize.len;
    const segEnd = segSize.val < 0 ? file.size : Math.min(file.size, segStart + segSize.val);
    out.container = 'mkv';

    const WANT = [MKV.SeekHead, MKV.Info, MKV.Tracks, MKV.Chapters, MKV.Attachments];
    const MAX = { [MKV.Attachments]: 16 * 1024 * 1024 };
    const found = {};
    const readEl = async (pos) => {
      const h = await readBytes(file, pos, 16);
      const id = ebmlId(h, 0);
      if (!id) return null;
      const sz = ebmlSize(h, id.len);
      if (!sz) return null;
      return { id: id.id, dataPos: pos + id.len + sz.len, size: sz.val };
    };
    const load = async (el) => {
      if (el.size < 0 || el.size > (MAX[el.id] || 32 * 1024 * 1024)) return;
      const buf = await readBytes(file, el.dataPos, el.size);
      found[el.id] = found[el.id] || { buf, el: { start: 0, end: buf.length } };
    };

    // Walk top-level elements up to the first Cluster.
    p = segStart;
    for (let guard = 0; p < segEnd && guard < 64; guard++) {
      const el = await readEl(p);
      if (!el || el.id === MKV.Cluster || el.size < 0) break;
      if (WANT.includes(el.id)) await load(el);
      p = el.dataPos + el.size;
    }
    // Elements stored after the clusters are reachable through the SeekHead.
    if (found[MKV.SeekHead]) {
      const { buf, el } = found[MKV.SeekHead];
      for (const seek of ebmlChildren(buf, el.start, el.end).filter((c) => c.id === MKV.Seek)) {
        const idEl = ebmlFind(buf, seek, MKV.SeekID);
        const posEl = ebmlFind(buf, seek, MKV.SeekPosition);
        if (!idEl || !posEl) continue;
        const target = ebmlUint(buf, idEl);
        if (!WANT.includes(target) || found[target] || target === MKV.SeekHead) continue;
        const el2 = await readEl(segStart + ebmlUint(buf, posEl));
        if (el2 && el2.id === target) await load(el2);
      }
    }

    if (found[MKV.Info]) {
      const { buf, el } = found[MKV.Info];
      out.title = out.title || ebmlStr(buf, ebmlFind(buf, el, MKV.Title));
    }

    if (found[MKV.Tracks]) {
      const { buf, el } = found[MKV.Tracks];
      for (const te of ebmlChildren(buf, el.start, el.end).filter((c) => c.id === MKV.TrackEntry)) {
        const type = ebmlUint(buf, ebmlFind(buf, te, MKV.TrackType));
        const def = ebmlFind(buf, te, MKV.FlagDefault);
        const track = {
          codec: ebmlStr(buf, ebmlFind(buf, te, MKV.CodecID)),
          lang: ebmlStr(buf, ebmlFind(buf, te, MKV.LanguageBCP47)) || ebmlStr(buf, ebmlFind(buf, te, MKV.Language)) || '',
          name: ebmlStr(buf, ebmlFind(buf, te, MKV.Name)),
          isDefault: def ? ebmlUint(buf, def) === 1 : true,
        };
        if (type === 2) {
          const audio = ebmlFind(buf, te, MKV.AudioEl);
          track.channels = ebmlUint(buf, ebmlFind(buf, audio, MKV.Channels)) || 0;
          out.audioTracks.push(track);
        } else if (type === 0x11) {
          out.subTracks.push(track);
        }
      }
    }

    if (found[MKV.Chapters]) {
      const { buf, el } = found[MKV.Chapters];
      const editions = ebmlChildren(buf, el.start, el.end).filter((c) => c.id === MKV.EditionEntry);
      const edition = editions.find((e) => ebmlUint(buf, ebmlFind(buf, e, MKV.EditionFlagDefault)) === 1) || editions[0];
      if (edition) {
        for (const atom of ebmlChildren(buf, edition.start, edition.end).filter((c) => c.id === MKV.ChapterAtom)) {
          if (ebmlUint(buf, ebmlFind(buf, atom, MKV.ChapterFlagHidden)) === 1) continue;
          const start = ebmlUint(buf, ebmlFind(buf, atom, MKV.ChapterTimeStart));
          if (start == null) continue;
          const display = ebmlFind(buf, atom, MKV.ChapterDisplay);
          out.chapters.push({ start: start / 1e9, end: null, title: ebmlStr(buf, ebmlFind(buf, display, MKV.ChapString)) });
        }
      }
    }

    if (found[MKV.Attachments] && !out.cover) {
      const { buf, el } = found[MKV.Attachments];
      const files = ebmlChildren(buf, el.start, el.end).filter((c) => c.id === MKV.AttachedFile).map((f) => ({
        name: ebmlStr(buf, ebmlFind(buf, f, MKV.FileName)),
        mime: ebmlStr(buf, ebmlFind(buf, f, MKV.FileMimeType)),
        data: ebmlFind(buf, f, MKV.FileData),
      })).filter((f) => /^image\//.test(f.mime) && f.data);
      const pick = files.find((f) => /^cover/i.test(f.name)) || files[0];
      if (pick) out.cover = new Blob([buf.slice(pick.data.start, pick.data.end)], { type: pick.mime });
    }
    return true;
  }

  // Audio/subtitle sample-entry codecs of an MP4/MOV (e.g. 'mp4a', 'ac-3', 'ec-3', 'tx3g').
  function mp4Tracks(b, moov, out) {
    for (const t of boxes(b, moov.start, moov.end).filter((x) => x.type === 'trak')) {
      const mdia = child(b, t, 'mdia');
      const hdlr = child(b, mdia, 'hdlr');
      const handler = hdlr ? ascii(b, hdlr.start + 8, 4) : '';
      const stsd = path(b, mdia, 'minf', 'stbl', 'stsd');
      if (!stsd || stsd.end - stsd.start < 16) continue;
      const codec = ascii(b, stsd.start + 12, 4);
      if (handler === 'soun') out.audioTracks.push({ codec, lang: '', name: '', isDefault: true });
      else if (handler === 'sbtl' || handler === 'subt') out.subTracks.push({ codec, lang: '', name: '' });
    }
  }

  /* ================= Public: parse a media file ================= */

  async function parse(file) {
    const out = { title: '', artist: '', albumArtist: '', album: '', cover: null, chapters: [], audioTracks: [], subTracks: [], container: '' };
    try {
      if (!(await parseID3(file, out)) && !(await parseMKV(file, out))) await parseMP4(file, out);
    } catch (e) {
      console.warn('Metadata parse failed', e);
    }
    out.chapters = out.chapters
      .filter((c) => isFinite(c.start) && c.start >= 0)
      .sort((a, b) => a.start - b.start);
    out.chapters.forEach((c, i) => { if (!c.title) c.title = 'Chapter ' + (i + 1); });
    out.artist = out.artist || out.albumArtist;
    return out;
  }

  /* ================= Chapter lists from text ================= */

  function parseClock(s) {
    if (s == null) return NaN;
    if (typeof s === 'number') return s;
    s = String(s).trim().replace(',', '.');
    if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s);
    const parts = s.split(':');
    if (parts.length < 2 || parts.length > 3) return NaN;
    let sec = 0;
    for (const p of parts) {
      if (!/^\d+(\.\d+)?$/.test(p)) return NaN;
      sec = sec * 60 + parseFloat(p);
    }
    return sec;
  }

  const TS = '((?:\\d+:)?\\d{1,2}:\\d{2}(?:[.,]\\d+)?)';
  const LEAD_RE = new RegExp('^\\s*[\\[(]?' + TS + '[\\])]?\\s*(?:[-–—:|.)>]\\s*)?(.*)$');
  const TRAIL_RE = new RegExp('^(.*?)\\s*[-–—|]?\\s*[\\[(]?' + TS + '[\\])]?\\s*$');

  function parseChapterText(text) {
    text = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    let list = [];

    if (/^\s*[[{]/.test(text)) {
      try {
        const j = JSON.parse(text);
        const arr = Array.isArray(j) ? j : (j.chapters || []);
        list = arr.map((c) => ({
          start: parseClock(c.startTime ?? c.start ?? c.start_time ?? c.time),
          title: c.title || c.name || '',
        }));
      } catch (e) { /* fall through */ }
    }

    if (!list.length && /^\[CHAPTER\]/m.test(text)) {
      for (const block of text.split(/^\[CHAPTER\]\s*$/m).slice(1)) {
        const tb = /TIMEBASE=(\d+)\/(\d+)/.exec(block);
        const st = /START=(\d+)/.exec(block);
        const ti = /title=(.*)/.exec(block);
        if (!st) continue;
        const base = tb ? +tb[1] / +tb[2] : 1 / 1e9;
        list.push({ start: +st[1] * base, title: ti ? ti[1].trim() : '' });
      }
    }

    if (!list.length && /^WEBVTT/.test(text) && global.KikiSubs) {
      list = global.KikiSubs.parse(text).map((c) => ({ start: c.start, title: c.text.replace(/<[^>]+>/g, '').replace(/\n/g, ' ') }));
    }

    if (!list.length && /^CHAPTER\d+\s*=/mi.test(text)) {
      const map = {};
      for (const line of text.split('\n')) {
        const m = /^CHAPTER(\d+)(NAME)?\s*=\s*(.*)$/i.exec(line.trim());
        if (!m) continue;
        map[m[1]] = map[m[1]] || {};
        if (m[2]) map[m[1]].title = m[3]; else map[m[1]].start = parseClock(m[3]);
      }
      list = Object.keys(map).sort((a, b) => a - b).map((k) => map[k]);
    }

    if (!list.length) {
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        let m = LEAD_RE.exec(line);
        if (m) { list.push({ start: parseClock(m[1]), title: m[2].trim() }); continue; }
        m = TRAIL_RE.exec(line);
        if (m) list.push({ start: parseClock(m[2]), title: m[1].trim() });
      }
    }

    return list
      .filter((c) => isFinite(c.start) && c.start >= 0)
      .sort((a, b) => a.start - b.start)
      .map((c, i) => ({ start: c.start, end: null, title: c.title || 'Chapter ' + (i + 1) }));
  }

  global.KikiMeta = { parse, parseChapterText, parseClock };
})(window);
