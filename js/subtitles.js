/* Kiki Player — subtitle parsing (SRT, WebVTT, ASS/SSA) and encoding detection. */
(function (global) {
  'use strict';

  function parseTime(s) {
    s = s.trim().replace(',', '.');
    const parts = s.split(':');
    let sec = 0;
    for (const p of parts) sec = sec * 60 + parseFloat(p);
    return sec;
  }

  function cleanCueText(t) {
    return t
      .replace(/\{\\[^}]*\}/g, '') // {\an8} style overrides
      .replace(/<\/?(font|span|c|v|lang|ruby|rt)[^>]*>/gi, '')
      .replace(/<(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d+>/g, '') // karaoke timestamps
      .trim();
  }

  function parseSrtVtt(text) {
    const cues = [];
    const blocks = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/);
    const timeRe = /((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
    for (const block of blocks) {
      const lines = block.split('\n');
      const i = lines.findIndex((l) => l.includes('-->'));
      if (i < 0) continue;
      const m = timeRe.exec(lines[i]);
      if (!m) continue;
      const body = cleanCueText(lines.slice(i + 1).join('\n'));
      if (!body) continue;
      cues.push({ start: parseTime(m[1]), end: parseTime(m[2]), text: body });
    }
    return cues;
  }

  function parseAss(text) {
    const cues = [];
    let format = null;
    let inEvents = false;
    for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
      const line = raw.trim();
      if (/^\[.*\]$/.test(line)) { inEvents = /^\[events\]$/i.test(line); continue; }
      if (!inEvents) continue;
      if (/^format:/i.test(line)) {
        format = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
        continue;
      }
      if (!/^dialogue:/i.test(line) || !format) continue;
      const fields = line.slice(9).split(',');
      const textIdx = format.indexOf('text');
      const get = (name) => (fields[format.indexOf(name)] || '').trim();
      const body = fields.slice(textIdx).join(',')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/gi, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (!body) continue;
      cues.push({ start: parseTime(get('start')), end: parseTime(get('end')), text: body });
    }
    return cues;
  }

  function parse(text, name) {
    const isAss = /\.(ass|ssa)$/i.test(name || '') || /^\s*\[Script Info\]/i.test(text);
    const cues = (isAss ? parseAss(text) : parseSrtVtt(text))
      .filter((c) => isFinite(c.start) && isFinite(c.end) && c.end > c.start);
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  /* Decode a subtitle file. Tries UTF-8 first, then a legacy code page that matches
   * the device language (very common for .srt files — e.g. Hebrew windows-1255). */
  const LEGACY = {
    he: 'windows-1255', iw: 'windows-1255', ar: 'windows-1256', fa: 'windows-1256', ru: 'windows-1251',
    uk: 'windows-1251', bg: 'windows-1251', sr: 'windows-1251', el: 'windows-1253', tr: 'windows-1254',
    pl: 'windows-1250', cs: 'windows-1250', hu: 'windows-1250', ro: 'windows-1250', hr: 'windows-1250',
    th: 'windows-874', vi: 'windows-1258', ja: 'shift_jis', zh: 'gbk', ko: 'euc-kr',
  };

  async function decodeFile(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
    if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (e) {
      const enc = guessLegacy(buf);
      try { return new TextDecoder(enc).decode(buf); } catch (e2) { return new TextDecoder('windows-1252').decode(buf); }
    }
  }

  const NON_LATIN = ['windows-1255', 'windows-1256', 'windows-1251', 'windows-1253', 'windows-874', 'shift_jis', 'gbk', 'euc-kr'];

  function guessLegacy(buf) {
    const langs = (navigator.languages || [navigator.language || 'en']).map((l) => l.slice(0, 2).toLowerCase());
    const lang = langs.find((l) => LEGACY[l]);
    const langEnc = lang ? LEGACY[lang] : null;
    let latin = 0, high = 0, c0 = 0, top = 0;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if ((b >= 65 && b <= 90) || (b >= 97 && b <= 122)) latin++;
      else if (b >= 0xc0) { high++; if (b < 0xe0) c0++; else if (b > 0xfa) top++; }
    }
    // Mostly Latin text with a few accents.
    if (high < 8 || high / (latin + high) < 0.3) return langEnc || 'windows-1252';
    if (langEnc && NON_LATIN.includes(langEnc)) return langEnc;
    // Mostly non-Latin: tell scripts apart by which byte ranges are used.
    if (c0 / high < 0.08 && top / high < 0.02) return 'windows-1255'; // Hebrew letters live in E0–FA only
    if (top / high > 0.03) return 'windows-1251'; // Cyrillic uses ы ь э ю я (FB–FF) a lot
    if (c0 / high > 0.2) return 'windows-1256'; // Arabic spreads across C1–FE
    return langEnc || 'windows-1252';
  }

  function vttTime(t) {
    t = Math.max(0, t);
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = (t % 60).toFixed(3).padStart(6, '0');
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + s;
  }

  function toVtt(cues, offset) {
    let out = 'WEBVTT\n\n';
    for (const c of cues) {
      const s = c.start + offset;
      const e = c.end + offset;
      if (e <= 0) continue;
      out += vttTime(s) + ' --> ' + vttTime(e) + '\n' + c.text.replace(/-->/g, '->') + '\n\n';
    }
    return out;
  }

  /* Safe HTML for display: escape everything, then re-allow <i>, <b>, <u>. */
  function toHtml(text) {
    return text
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/&lt;(\/?)(i|b|u)&gt;/gi, '<$1$2>')
      .replace(/&lt;[^&]*?&gt;/g, '')
      .split('\n').map((l) => '<span dir="auto">' + l + '</span>').join('<br>');
  }

  /* Binary search for cues active at time t. */
  function activeCues(cues, t) {
    let lo = 0;
    let hi = cues.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    const out = [];
    for (let i = idx; i >= 0 && i > idx - 8; i--) {
      if (cues[i].start <= t && cues[i].end > t) out.unshift(cues[i]);
    }
    return out;
  }

  global.KikiSubs = { parse, decodeFile, toVtt, toHtml, activeCues };
})(window);
