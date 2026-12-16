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
    search, lookup, follow, unfollow, isFollowing, followed, cachedEpisodes, findEpisode,
    inbox, inboxItems, dismiss, clearInbox, refresh, lastChecked,
  };
})(window);
