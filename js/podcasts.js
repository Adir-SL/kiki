/* Kiki Player — podcasts from the Apple Podcasts directory.
 *
 * Apple's public Search and Lookup APIs allow browser requests (CORS), so no server is
 * needed: search finds shows, lookup returns a show's latest episodes (up to 200) with
 * their audio URLs, which stream straight into the player.
 *
 * Follows, cached episode lists and the inbox live in localStorage on this device.
 * Web apps can't run in the background on iPhone, so new episodes are picked up whenever
 * the app is opened or brought back to the front (and every 30 minutes while it's open).
 */
(function (global) {
  'use strict';

  const API = 'https://itunes.apple.com';
  const KEEP_EPISODES = 60;      // cached per show
  const INBOX_MAX = 150;
  const STALE_MS = 30 * 60 * 1000;

  const read = (k, d) => { try { const v = localStorage.getItem('kiki.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const write = (k, v) => { try { localStorage.setItem('kiki.' + k, JSON.stringify(v)); } catch (e) { /* full */ } };
  const del = (k) => { try { localStorage.removeItem('kiki.' + k); } catch (e) { /* ignore */ } };

  // Apple's stores are per country; use the device's region so local shows are found.
  function country() {
    const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en-US'];
    for (const l of langs) { const m = /-([A-Za-z]{2})\b/.exec(l); if (m) return m[1].toLowerCase(); }
    const lang = (langs[0] || '').slice(0, 2).toLowerCase();
    return { he: 'il', iw: 'il', ja: 'jp', ko: 'kr', de: 'de', fr: 'fr', es: 'es', it: 'it', nl: 'nl', pt: 'br', ru: 'ru', sv: 'se' }[lang] || 'us';
  }

  async function getJSON(url) {
    let res;
    try { res = await fetch(url); } catch (e) { throw new Error('Couldn’t reach Apple Podcasts. Are you online?'); }
    if (!res.ok) throw new Error(`Apple Podcasts didn’t answer (HTTP ${res.status}). Try again in a moment.`);
    return res.json();
  }

  const big = (u) => (u ? u.replace(/\/\d+x\d+(bb)?\.(jpg|png|webp)$/i, '/600x600bb.$2') : '');
  function normPodcast(r) {
    return {
      id: String(r.collectionId),
      title: r.collectionName || r.trackName || 'Podcast',
      author: r.artistName || '',
      art: big(r.artworkUrl600 || r.artworkUrl100 || r.artworkUrl60 || ''),
      genre: r.primaryGenreName || '',
      count: r.trackCount || 0,
      feed: r.feedUrl || '',
    };
  }
  function normEpisode(r) {
    const desc = String(r.description || r.shortDescription || '').replace(/\s+/g, ' ').trim();
    return {
      id: String(r.trackId),
      pod: String(r.collectionId),
      title: r.trackName || 'Episode',
      date: Date.parse(r.releaseDate) || 0,
      dur: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
      url: r.episodeUrl || r.previewUrl || '',
      video: r.episodeContentType === 'video',
      desc: desc.length > 240 ? desc.slice(0, 237) + '…' : desc,
      art: big(r.artworkUrl600 || r.artworkUrl160 || ''),
    };
  }

  async function search(term) {
    term = String(term || '').trim();
    if (!term) return [];
    const q = (c) => `${API}/search?media=podcast&entity=podcast&limit=30&term=${encodeURIComponent(term)}${c ? '&country=' + c : ''}`;
    const c = country();
    let data = await getJSON(q(c));
    let list = (data.results || []).filter((r) => r.collectionId && r.feedUrl !== undefined);
    if (!list.length && c !== 'us') { data = await getJSON(q('us')); list = (data.results || []).filter((r) => r.collectionId); }
    return list.map(normPodcast);
  }

  // A show and its latest episodes, newest first.
  async function lookup(id, limit) {
    if (String(id).startsWith('rss:')) {
      const url = knownFeeds[id] || (follows()[id] && follows()[id].feed);
      if (!url) throw new Error('This feed link is no longer known. Add it again.');
      const r = await fetchFeed(url);
      return { podcast: r.podcast, episodes: r.episodes.slice(0, limit || 100) };
    }
    const q = (c) => `${API}/lookup?id=${encodeURIComponent(id)}&media=podcast&entity=podcastEpisode&limit=${limit || 100}${c ? '&country=' + c : ''}`;
    let data = await getJSON(q(country()));
    if (!(data.results || []).length) data = await getJSON(q(''));
    const results = data.results || [];
    const showRow = results.find((r) => r.wrapperType === 'track' || r.kind === 'podcast');
    const episodes = results.filter((r) => r.wrapperType === 'podcastEpisode' && (r.episodeUrl || r.previewUrl))
      .map(normEpisode).sort((a, b) => b.date - a.date);
    if (!showRow && !episodes.length) throw new Error('This show isn’t available in Apple Podcasts any more.');
    const podcast = showRow ? normPodcast(showRow) : { id: String(id), title: results[0] && results[0].collectionName || 'Podcast', author: '', art: episodes[0] ? episodes[0].art : '', genre: '', count: 0, feed: '' };
    return { podcast, episodes };
  }

  /* --- RSS feeds ---
   * Read straight from the browser. Most hosts allow it (Megaphone, Simplecast, Anchor,
   * Libsyn, Buzzsprout, Omny, Art19…); some (Acast, NPR, Spreaker) don't. Nothing goes
   * through a third-party proxy: private feed links contain personal access keys. */
  const knownFeeds = {}; // show id → feed URL, for shows opened from a link
  const feedMemo = {};   // feed URL → { at, result }, to avoid fetching twice in a row

  function hash(str) {
    let h1 = 0x811c9dc5, h2 = 0;
    for (let i = 0; i < str.length; i++) { h1 = Math.imul(h1 ^ str.charCodeAt(i), 16777619); h2 = (h2 * 31 + str.charCodeAt(i)) | 0; }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
  }
  // podcast://, feed://, itpc:// and bare host/path links → https://
  function normalizeFeedUrl(text) {
    let u = String(text || '').trim();
    if (!u) return null;
    u = u.replace(/^(podcast|feed|itpc|pcast):\/\//i, 'https://').replace(/^feed:(?=https?:)/i, '');
    if (!/^https?:\/\//i.test(u)) {
      if (!/^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(u)) return null;
      u = 'https://' + u;
    }
    try { return new URL(u).href; } catch (e) { return null; }
  }
  const looksLikeFeed = (text) => /^(https?|podcast|feed|itpc|pcast):/i.test(String(text).trim())
    || /^[\w-]+(\.[\w-]+)+\/\S+/.test(String(text).trim());
  const feedId = (url) => 'rss:' + hash(url);

  function kids(el, names) {
    if (!el) return [];
    const want = names.map((n) => n.toLowerCase());
    return Array.from(el.children).filter((c) => want.includes(c.nodeName.toLowerCase()));
  }
  const kid = (el, ...names) => kids(el, names)[0] || null;
  const txt = (el, ...names) => { const k = kid(el, ...names); return k ? k.textContent.trim() : ''; };
  function plain(html) {
    if (!html) return '';
    if (!/[<&]/.test(html)) return html.replace(/\s+/g, ' ').trim();
    const d = new DOMParser().parseFromString(html, 'text/html');
    return (d.body ? d.body.textContent : '').replace(/\s+/g, ' ').trim();
  }
  function parseDuration(v) {
    v = String(v || '').trim();
    if (!v) return 0;
    if (/^\d+(\.\d+)?$/.test(v)) return Math.round(parseFloat(v));
    const parts = v.split(':').map((x) => parseFloat(x) || 0);
    return Math.round(parts.reduce((t, x) => t * 60 + x, 0));
  }
  const imageOf = (el) => {
    const it = kid(el, 'itunes:image');
    if (it && it.getAttribute('href')) return it.getAttribute('href');
    const img = kid(el, 'image');
    if (img) return txt(img, 'url') || img.getAttribute('href') || '';
    const mt = kid(el, 'media:thumbnail');
    return mt ? mt.getAttribute('url') || '' : '';
  };

  async function fetchFeed(rawUrl) {
    const url = normalizeFeedUrl(rawUrl);
    if (!url) throw new Error('That doesn’t look like a feed link.');
    const memo = feedMemo[url];
    if (memo && Date.now() - memo.at < 60000) return memo.result;
    let res;
    try { res = await fetch(url, { cache: 'no-cache' }); }
    catch (e) {
      throw new Error(navigator.onLine === false
        ? 'You seem to be offline.'
        : 'This feed’s server doesn’t let web apps read it (common with Acast, NPR and Spreaker). If the show is in Apple Podcasts, search for it by name instead.');
    }
    if (!res.ok) throw new Error(res.status === 404 ? 'No feed found at that link (404).' : `The feed’s server answered with an error (HTTP ${res.status}).`);
    const text = await res.text();
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const channel = doc.querySelector('rss > channel') || doc.querySelector('channel');
    if (!channel || doc.querySelector('parsererror')) throw new Error('That link isn’t a podcast feed (no RSS found).');
    const id = feedId(url);
    const art = imageOf(channel);
    const podcast = {
      id, title: txt(channel, 'title') || 'Podcast',
      author: txt(channel, 'itunes:author', 'author', 'managingEditor') || '',
      art, genre: (kid(channel, 'itunes:category') || { getAttribute: () => '' }).getAttribute('text') || '',
      count: 0, feed: url, src: 'rss',
    };
    const episodes = [];
    for (const item of kids(channel, ['item'])) {
      const enc = kid(item, 'enclosure') || kid(item, 'media:content');
      const mediaUrl = enc && enc.getAttribute('url');
      if (!mediaUrl) continue;
      const type = (enc.getAttribute('type') || '').toLowerCase();
      const guid = txt(item, 'guid') || mediaUrl;
      const desc = plain(txt(item, 'itunes:summary') || txt(item, 'description') || txt(item, 'content:encoded'));
      episodes.push({
        id: 'rss:' + hash(url + '|' + guid), pod: id,
        title: txt(item, 'title') || txt(item, 'itunes:title') || 'Episode',
        date: Date.parse(txt(item, 'pubDate') || txt(item, 'dc:date')) || 0,
        dur: parseDuration(txt(item, 'itunes:duration')),
        url: mediaUrl,
        video: type.startsWith('video/') || /\.(mp4|m4v|mov)(\?|$)/i.test(mediaUrl),
        desc: desc.length > 240 ? desc.slice(0, 237) + '…' : desc,
        art: imageOf(item) || art,
      });
    }
    episodes.sort((a, b) => b.date - a.date);
    podcast.count = episodes.length;
    if (!episodes.length) throw new Error('This feed has no playable episodes.');
    knownFeeds[id] = url;
    const result = { podcast, episodes: episodes.slice(0, 100) };
    feedMemo[url] = { at: Date.now(), result };
    return result;
  }

  /* --- follows, cached episodes, inbox --- */
  const follows = () => read('pods', {});
  const isFollowing = (id) => !!follows()[id];
  const followed = () => Object.values(follows()).sort((a, b) => (b.newest || 0) - (a.newest || 0));
  const cachedEpisodes = (id) => read('eps.' + id, []);
  function cacheEpisodes(id, episodes) { write('eps.' + id, episodes.slice(0, KEEP_EPISODES)); }

  const inbox = () => read('inbox', []);
  function saveInbox(list) {
    list.sort((a, b) => b.date - a.date);
    write('inbox', list.slice(0, INBOX_MAX));
  }
  function addToInbox(episodes) {
    const list = inbox();
    let added = 0;
    for (const e of episodes) {
      if (list.some((x) => x.id === e.id)) continue;
      list.push({ id: e.id, pod: e.pod, date: e.date });
      added++;
    }
    if (added) saveInbox(list);
    return added;
  }
  function dismiss(epId) {
    const list = inbox();
    const next = list.filter((x) => x.id !== String(epId));
    if (next.length !== list.length) saveInbox(next);
  }
  function clearInbox() { write('inbox', []); }
  // Inbox items with their episode and show details (from the cache).
  function inboxItems() {
    const pods = follows();
    const eps = {};
    return inbox().map((x) => {
      if (!eps[x.pod]) eps[x.pod] = cachedEpisodes(x.pod);
      const ep = eps[x.pod].find((e) => e.id === x.id);
      return ep && pods[x.pod] ? { ep, pod: pods[x.pod] } : null;
    }).filter(Boolean);
  }
  function findEpisode(podId, epId) {
    const ep = cachedEpisodes(podId).find((e) => e.id === String(epId));
    return ep ? { ep, pod: follows()[podId] || null } : null;
  }

  // Following a show puts its latest episode in the inbox, like Apple Podcasts.
  function follow(podcast, episodes) {
    const pods = follows();
    const newest = episodes.reduce((m, e) => Math.max(m, e.date), 0);
    pods[podcast.id] = Object.assign({}, podcast, { followedAt: Date.now(), checkedAt: Date.now(), newest });
    write('pods', pods);
    cacheEpisodes(podcast.id, episodes);
    if (episodes[0]) addToInbox([episodes[0]]);
  }
  function unfollow(id) {
    const pods = follows();
    delete pods[id];
    write('pods', pods);
    del('eps.' + id);
    saveInbox(inbox().filter((x) => x.pod !== String(id)));
  }

  // Check followed shows for new episodes. Resolves to the number added to the inbox.
  let refreshing = null;
  function refresh(force) {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const pods = follows();
      const due = Object.values(pods).filter((p) => force || Date.now() - (p.checkedAt || 0) > STALE_MS);
      let added = 0;
      let failed = 0;
      const one = async (p) => {
        try {
          const { podcast, episodes } = await lookup(p.id, 50);
          const cur = follows();
          if (!cur[p.id]) return; // unfollowed meanwhile
          const fresh = episodes.filter((e) => e.date > (cur[p.id].newest || 0));
          added += addToInbox(fresh);
          // keep older cached episodes that fell outside this lookup
          const merged = episodes.concat(cachedEpisodes(p.id).filter((o) => !episodes.some((e) => e.id === o.id)));
          cacheEpisodes(p.id, merged.sort((a, b) => b.date - a.date));
          cur[p.id] = Object.assign(cur[p.id], {
            title: podcast.title || cur[p.id].title, author: podcast.author || cur[p.id].author, art: podcast.art || cur[p.id].art,
            checkedAt: Date.now(), newest: Math.max(cur[p.id].newest || 0, ...episodes.map((e) => e.date)),
          });
          write('pods', cur);
        } catch (e) { failed++; }
      };
      for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map(one));
      if (failed && failed === due.length) throw new Error('Couldn’t check for new episodes. Are you online?');
      return added;
    })();
    refreshing.then(() => { refreshing = null; }, () => { refreshing = null; });
    return refreshing;
  }
  const lastChecked = () => Object.values(follows()).reduce((m, p) => Math.max(m, p.checkedAt || 0), 0);

  global.KikiPods = {
    search, lookup, fetchFeed, looksLikeFeed, follow, unfollow, isFollowing, followed, cachedEpisodes, findEpisode,
    inbox, inboxItems, dismiss, clearInbox, refresh, lastChecked,
  };
})(window);
