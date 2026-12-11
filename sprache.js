// Sprachnotiz-Baustein: Mikrofon aufnehmen und mit Whisper (im Browser) in Text umwandeln.
// Benutzung:
//   const sp = new Sprache({ onStatus: (s) => ... });
//   await sp.start();          // Aufnahme beginnt
//   const text = await sp.stop();  // Aufnahme endet, Text kommt zurück
// Status-Werte: { phase: 'laden', prozent } | 'aufnahme' | 'erkennen' | 'bereit'

const MODELL_FLAG = 'sprache.modellGeladen';
const MAX_SEKUNDEN = 60;

export const modellSchonGeladen = () => {
  try { return localStorage.getItem(MODELL_FLAG) === '1'; } catch { return false; }
};

export const mikrofonMoeglich = () =>
  !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && window.Worker);

export class Sprache {
  constructor({ onStatus = () => {}, onAutoStop = () => {} } = {}) {
    this.onStatus = onStatus;
    this.onAutoStop = onAutoStop;
    this.worker = null;
    this.nextId = 1;
    this.pending = new Map();
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
    this.timer = null;
    this.ladeFehler = null; // Fehler beim Laden des Modells (wird beim Erkennen gemeldet)
    this.wakeLock = null;
  }

  /** Bildschirm während des Modell-Downloads wach halten (sonst bricht das Handy ab). */
  async _wach(an) {
    try {
      if (an && !this.wakeLock && navigator.wakeLock) this.wakeLock = await navigator.wakeLock.request('screen');
      if (!an && this.wakeLock) { await this.wakeLock.release(); this.wakeLock = null; }
    } catch { /* nicht unterstützt – egal */ }
  }

  _worker() {
    if (!this.worker) {
      this.worker = new Worker(new URL('./sprache-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }) => {
        if (data.type === 'progress') {
          this.onStatus({ phase: 'laden', prozent: Math.round((data.loaded / data.total) * 100) });
          return;
        }
        if (data.type === 'busy') { this.onStatus({ phase: 'erkennen' }); return; }
        const p = this.pending.get(data.id);
        if (!p) return;
        this.pending.delete(data.id);
        if (data.type === 'error') p.reject(new Error(data.message));
        else {
          try { localStorage.setItem(MODELL_FLAG, '1'); } catch {}
          p.resolve(data.text);
        }
      };
      this.worker.onerror = (e) => {
        for (const p of this.pending.values()) p.reject(new Error(e.message || 'Fehler im Sprach-Modul'));
        this.pending.clear();
        this.worker = null;
      };
    }
    return this.worker;
  }

  _send(msg, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._worker().postMessage({ ...msg, id }, transfer);
    });
  }

  /** Lädt das Sprachmodell (beim ersten Mal ca. 80 MB, danach aus dem Speicher). */
  vorbereiten() {
    if (!this._laden) {
      this.ladeFehler = null;
      if (!modellSchonGeladen()) this._wach(true);
      this._laden = this._send({ type: 'load' })
        .then(() => { try { localStorage.setItem(MODELL_FLAG, '1'); } catch {} })
        .catch((err) => { this.ladeFehler = err; this._laden = null; throw err; })
        .finally(() => this._wach(false));
    }
    return this._laden;
  }

  get nimmtAuf() {
    return this.recorder?.state === 'recording';
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream);
    this.recorder.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.recorder.start();
    this.onStatus({ phase: 'aufnahme' });
    this.timer = setTimeout(() => this.onAutoStop(), MAX_SEKUNDEN * 1000);
    this.vorbereiten().catch(() => {}); // Modell parallel zur Aufnahme laden
  }

  async stop() {
    clearTimeout(this.timer);
    const rec = this.recorder;
    if (!rec) return '';
    const fertig = new Promise((r) => { rec.onstop = r; });
    if (rec.state !== 'inactive') rec.stop();
    await fertig;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.recorder = null;
    this.stream = null;
    const blob = new Blob(this.chunks, { type: rec.mimeType });
    this.chunks = [];
    return this.erkennen(blob);
  }

  /** Abbrechen ohne Erkennung. */
  abbrechen() {
    clearTimeout(this.timer);
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.stop();
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.recorder = null;
    this.stream = null;
    this.chunks = [];
  }

  /** Beliebige Audiodatei/Blob in Text umwandeln. */
  async erkennen(blob) {
    this.onStatus({ phase: 'erkennen' });
    const audio = await zuMono16k(blob);
    try {
      await this.vorbereiten(); // falls das Modell noch lädt: warten (Fortschritt wird angezeigt)
      this.onStatus({ phase: 'erkennen' });
      const text = await this._send({ type: 'run', audio }, [audio.buffer]);
      return aufraeumen(text);
    } finally {
      this.onStatus({ phase: 'bereit' });
    }
  }
}

/** Audio dekodieren, auf 16 kHz Mono bringen (Whisper-Format). */
async function zuMono16k(blob) {
  const data = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ sampleRate: 16000 });
  try {
    const buf = await ctx.decodeAudioData(data);
    if (buf.numberOfChannels === 1) return buf.getChannelData(0).slice();
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buf.numberOfChannels;
    }
    return out;
  } finally {
    ctx.close?.();
  }
}

/** Whisper-Text glätten: Leerzeichen, Schlusspunkt, typische Stille-Halluzinationen. */
function aufraeumen(text) {
  let t = (text || '').replace(/\s+/g, ' ').trim();
  if (/^(\[.*\]|\(.*\)|untertitel.*|vielen dank\.?|tschüss\.?)$/i.test(t)) return '';
  t = t.replace(/[.。]+$/, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}
