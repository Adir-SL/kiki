/* Kiki Player — persistence.
 * localStorage: settings, library records (positions, bookmarks, chapters), thumbnails.
 * IndexedDB:    offline file copies, File System Access handles, subtitle texts.
 */
(function (global) {
  'use strict';

  const PREFIX = 'kiki.';

  const ls = {
    get(k, d) {
      try {
        const v = localStorage.getItem(PREFIX + k);
        return v == null ? d : JSON.parse(v);
      } catch (e) { return d; }
    },
    set(k, v) {
      try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); return true; }
      catch (e) { console.warn('localStorage write failed', e); return false; }
    },
    del(k) { try { localStorage.removeItem(PREFIX + k); } catch (e) { /* ignore */ } },
  };

  let records = ls.get('records', {});

  // Keep in sync with other tabs.
  global.addEventListener('storage', (e) => {
    if (e.key === PREFIX + 'records') records = ls.get('records', {});
  });

  /* ---------- IndexedDB ---------- */
  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!('indexedDB' in global)) return reject(new Error('IndexedDB unavailable'));
        const req = indexedDB.open('kiki-player', 2);
        req.onupgradeneeded = () => {
          const d = req.result;
          for (const s of ['files', 'handles', 'subs', 'audio']) {
            if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  function tx(store, mode, fn) {
    return db().then((d) => new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    }));
  }
  const idbGet = (s, k) => tx(s, 'readonly', (st) => st.get(k));
  const idbPut = (s, k, v) => tx(s, 'readwrite', (st) => st.put(v, k));
  const idbDel = (s, k) => tx(s, 'readwrite', (st) => st.delete(k)).catch(() => {});
  const idbKeys = (s) => tx(s, 'readonly', (st) => st.getAllKeys()).catch(() => []);

  const Store = {
    /* settings */
    getSettings(defaults) { return Object.assign({}, defaults, ls.get('settings', {})); },
    saveSettings(s) { ls.set('settings', s); },

    /* library records */
    all() {
      return Object.values(records).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    },
    get(key) { return records[key] || null; },
    put(rec) {
      records[rec.key] = rec;
      ls.set('records', records);
    },
    remove(key) {
      delete records[key];
      ls.set('records', records);
      ls.del('thumb.' + key);
      idbDel('files', key);
      idbDel('handles', key);
      idbDel('subs', key);
      idbDel('audio', key);
    },
    clearAll() {
      for (const key of Object.keys(records)) ls.del('thumb.' + key);
      records = {};
      ls.set('records', records);
      return Promise.all(['files', 'handles', 'subs', 'audio'].map((s) => tx(s, 'readwrite', (st) => st.clear()).catch(() => {})));
    },

    getThumb(key) { return ls.get('thumb.' + key, null); },
    setThumb(key, dataUrl) { ls.set('thumb.' + key, dataUrl); },

    /* offline copies */
    putFile(key, file) {
      return idbPut('files', key, { blob: file, name: file.name, type: file.type, size: file.size, lastModified: file.lastModified });
    },
    async getFile(key) {
      const v = await idbGet('files', key);
      if (!v || !v.blob) return null;
      const b = v.blob;
      if (b instanceof File) return b;
      try { return new File([b], v.name, { type: v.type || b.type, lastModified: v.lastModified }); }
      catch (e) { b.name = v.name; return b; }
    },
    delFile(key) { return idbDel('files', key); },
    offlineKeys() { return idbKeys('files'); },

    /* File System Access handles (Chromium desktop) */
    putHandle(key, handle) { return idbPut('handles', key, handle).catch(() => {}); },
    getHandle(key) { return idbGet('handles', key).catch(() => null); },
    handleKeys() { return idbKeys('handles'); },

    /* subtitles: [{name, text}] */
    putSubs(key, list) { return idbPut('subs', key, list).catch(() => {}); },
    getSubs(key) { return idbGet('subs', key).catch(() => null); },

    /* converted audio tracks: {blob, track} */
    putAudio(key, value) { return idbPut('audio', key, value); },
    getAudio(key) { return idbGet('audio', key).catch(() => null); },
    delAudio(key) { return idbDel('audio', key); },

    async estimate() {
      try { return navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; }
      catch (e) { return null; }
    },
    async persist() {
      try { return navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; }
      catch (e) { return false; }
    },
  };

  global.KikiStore = Store;
})(window);
