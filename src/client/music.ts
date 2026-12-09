// Arena music: one long track on loop, starting somewhere random each time the map loads.
// Quiets right down when a round starts, comes back up for the replay and between rounds.
// The track is a file you load once from your device; it's kept in this browser (IndexedDB), never uploaded.

const DB = 'pxb-music', STORE = 'track', KEY = 'current';
const SET_KEY = 'pxb.music.v1';
/** how much of the track gets played: a stretch about this long */
const CLIP_SECS = 300;
type Settings = { vol: number; on: boolean; duck: number };

function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function getTrack(): Promise<{ blob: Blob; name: string } | null> {
  try {
    const db = await idb();
    return await new Promise((res) => { const q = db.transaction(STORE).objectStore(STORE).get(KEY); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); });
  } catch { return null; }
}
async function putTrack(blob: Blob, name: string) {
  const db = await idb();
  await new Promise<void>((res, rej) => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).put({ blob, name }, KEY); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
}

export class Music {
  set: Settings = { vol: 0.6, on: true, duck: 0.12 };
  trackName = '';
  private el = new Audio();
  private ctx?: AudioContext;
  private gain?: GainNode;
  private level = 1; // 1 = full, set.duck = quiet during a round
  private started = false;
  private url = '';

  constructor() {
    try { Object.assign(this.set, JSON.parse(localStorage.getItem(SET_KEY) || '{}')); } catch { /* ignore */ }
    this.el.loop = true; this.el.preload = 'auto'; this.el.crossOrigin = 'anonymous';
    // a hosted track, if one is ever added at public/audio/arena.mp3; otherwise the one you loaded
    getTrack().then((t) => {
      if (t) { this.useBlob(t.blob, t.name); return; }
      fetch('audio/arena.mp3').then(async (r) => { if (r.ok && /audio/.test(r.headers.get('content-type') || '')) this.useBlob(await r.blob(), 'arena.mp3'); }).catch(() => {});
    });
  }
  /**
   * Only a ~5 minute piece of the track is ever played: a random stretch of the file's bytes (MP3 frames stand
   * on their own, so a cut plays fine), picked each time the map loads and looped. Nothing is decoded up front.
   */
  private useBlob(b: Blob, name: string) {
    this.trackName = name;
    const probe = new Audio(), purl = URL.createObjectURL(b);
    probe.preload = 'metadata';
    const pick = () => {
      const d = probe.duration; URL.revokeObjectURL(purl);
      let piece = b;
      if (isFinite(d) && d > CLIP_SECS + 20) {
        const want = Math.floor(b.size * CLIP_SECS / d), from = Math.floor(Math.random() * (b.size - want));
        piece = b.slice(from, from + want, b.type || 'audio/mpeg');
      }
      if (this.url.startsWith('blob:')) URL.revokeObjectURL(this.url);
      this.url = URL.createObjectURL(piece); this.el.src = this.url; this.clipped = piece !== b;
      if (this.started) this.playFromRandom();
    };
    probe.addEventListener('loadedmetadata', pick, { once: true });
    probe.addEventListener('error', pick, { once: true });
    probe.src = purl;
  }
  private clipped = false;
  /** load a track from your device (kept in this browser) */
  async load(file: File) { await putTrack(file, file.name); this.useBlob(file, file.name); }
  save() { try { localStorage.setItem(SET_KEY, JSON.stringify(this.set)); } catch { /* ignore */ } this.apply(0.2); }

  /** first tap / click: audio can start now */
  start() {
    if (this.started) return; this.started = true;
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC();
      const src = this.ctx.createMediaElementSource(this.el);
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0;
      src.connect(this.gain).connect(this.ctx.destination);
    } catch { /* plain element volume then */ }
    this.playFromRandom();
  }
  private playFromRandom() {
    if (!this.url || !this.set.on) return;
    const go = () => { const d = this.el.duration; if (!this.clipped && isFinite(d) && d > 30) this.el.currentTime = Math.random() * (d - 20); this.el.play().catch(() => {}); this.apply(2.5); };
    if (this.el.readyState >= 1) go(); else this.el.addEventListener('loadedmetadata', go, { once: true });
  }
  /** the music as a track to record along with a video (null if there's no music running) */
  private dest?: MediaStreamAudioDestinationNode;
  captureTrack(): MediaStreamTrack | null {
    if (!this.ctx || !this.gain || !this.url || !this.set.on) return null;
    if (!this.dest) { this.dest = this.ctx.createMediaStreamDestination(); this.gain.connect(this.dest); }
    return this.dest.stream.getAudioTracks()[0] ?? null;
  }
  /** round starting: fade right down; round over / replay / roaming: back up */
  duck(on: boolean, secs = on ? 0.7 : 1.8) { this.level = on ? this.set.duck : 1; this.apply(secs); }
  private apply(secs: number) {
    const v = this.set.on ? this.set.vol * this.level : 0;
    if (!this.set.on) this.el.pause(); else if (this.started && this.el.paused && this.url) this.el.play().catch(() => {});
    if (this.gain && this.ctx) {
      const g = this.gain.gain, now = this.ctx.currentTime;
      g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(v, now + secs);
    } else this.el.volume = v;
  }
}
