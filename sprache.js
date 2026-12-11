// Sprachnotiz-Baustein: Mikrofon aufnehmen und mit Whisper (im Browser) in Text umwandeln.
// Benutzung:
//   const sp = new Sprache({ onStatus: (s) => ... });
//   await sp.start();              // Aufnahme beginnt (Modell lädt parallel)
//   const text = await sp.stop();  // Aufnahme endet, Text kommt zurück
//   sp.zuruecksetzen();            // hängendes Laden/Erkennen abbrechen
// Status-Werte (s.phase):
//   'laden' (+ s.teil 'engine'|'modell', s.prozent) | 'starten' | 'aufnahme' | 'erkennen' | 'bereit'

const MODELL_FLAG = 'sprache.modellGeladen';
const FEHLER_KEY = 'sprache.letzterFehler';
const MAX_SEKUNDEN = 60;
const STILLE_MS = 180000; // so lange ohne jede Rückmeldung vom Worker = hängt

export const modellSchonGeladen = () => {
  try { return localStorage.getItem(MODELL_FLAG) === '1'; } catch { return false; }
};
export const letzterFehler = () => {
  try { return JSON.parse(localStorage.getItem(FEHLER_KEY) || 'null'); } catch { return null; }
};
function merkeFehler(msg) {
  try { localStorage.setItem(FEHLER_KEY, JSON.stringify({ msg, zeit: Date.now() })); } catch {}
}

export const mikrofonMoeglich = () =>
  !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && window.Worker);

/** Heruntergeladenes Modell + Engine vom Gerät entfernen (für "neu laden"). */
export async function modellLoeschen() {
  try { localStorage.removeItem(MODELL_FLAG); localStorage.removeItem(FEHLER_KEY); } catch {}
  for (const k of await caches.keys()) {
    if (k.startsWith('transformers') || k.startsWith('notizen-vendor')) await caches.delete(k);
  }
}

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
    this.wachhund = null;
    this.wakeLock = null;
    this._laden = null;
  }

  /** Bildschirm während des Downloads wach halten (sonst bricht das Handy ab). */
  async _wach(an) {
    try {
      if (an && !this.wakeLock && navigator.wakeLock) this.wakeLock = await navigator.wakeLock.request('screen');
      if (!an && this.wakeLock) { await this.wakeLock.release(); this.wakeLock = null; }
    } catch { /* nicht unterstützt – egal */ }
  }

  /** Alle offenen Aufträge mit Fehler beenden und den Worker wegwerfen. */
  _abbruch(meldung) {
    clearTimeout(this.wachhund);
    this.worker?.terminate();
    this.worker = null;
    this._laden = null;
    const err = new Error(meldung);
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this._wach(false);
  }

  /** Wachhund: meldet sich der Worker zu lange gar nicht, gilt er als hängend. */
  _wachhundNeu() {
    clearTimeout(this.wachhund);
    if (this.pending.size) {
      this.wachhund = setTimeout(() => this._abbruch(
        'Keine Rückmeldung der Spracherkennung (Zeitüberschreitung). Vermutlich reicht der Arbeitsspeicher nicht oder die Verbindung ist abgerissen.'
      ), STILLE_MS);
    }
  }

  _worker() {
    if (!this.worker) {
      this.worker = new Worker(new URL('./sprache-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }) => {
        this._wachhundNeu();
        if (data.type === 'progress') { this.onStatus({ phase: 'laden', teil: data.teil, prozent: data.prozent }); return; }
        if (data.type === 'init') { this.onStatus({ phase: 'starten' }); return; }
        if (data.type === 'busy') { this.onStatus({ phase: 'erkennen' }); return; }
        if (data.type === 'fatal') { this._abbruch(data.message); return; }
        const p = this.pending.get(data.id);
        if (!p) return;
        this.pending.delete(data.id);
        this._wachhundNeu();
        if (data.type === 'error') p.reject(new Error(data.message));
        else p.resolve(data.text);
      };
      this.worker.onerror = (e) => {
        e.preventDefault?.();
        this._abbruch(e.message || 'Fehler im Sprach-Modul (Worker abgestürzt)');
      };
      this.worker.onmessageerror = () => this._abbruch('Fehler bei der Datenübergabe ans Sprach-Modul');
    }
    return this.worker;
  }

  _send(msg, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._worker().postMessage({ ...msg, id }, transfer);
      this._wachhundNeu();
    });
  }

  /** Lädt Engine + Sprachmodell (beim ersten Mal ca. 100 MB, danach aus dem Speicher). */
  vorbereiten() {
    if (!this._laden) {
      if (!modellSchonGeladen()) this._wach(true);
      this._laden = this._send({ type: 'load' })
        .then(() => {
          try { localStorage.setItem(MODELL_FLAG, '1'); localStorage.removeItem(FEHLER_KEY); } catch {}
        })
        .catch((err) => { this._laden = null; merkeFehler(err.message); throw err; })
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
    this.vorbereiten().catch(() => {}); // Modell parallel zur Aufnahme laden (Fehler meldet erkennen())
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

  /** Aufnahme abbrechen ohne Erkennung. */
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

  /** Laden/Erkennen abbrechen (z. B. wenn es hängt). Bereits Geladenes bleibt gespeichert. */
  zuruecksetzen() {
    this.abbrechen();
    this._abbruch('Abgebrochen');
    this.onStatus({ phase: 'bereit' });
  }

  /** Beliebige Audiodatei/Blob in Text umwandeln. */
  async erkennen(blob) {
    this.onStatus({ phase: 'erkennen' });
    try {
      const audio = await zuMono16k(blob);
      await this.vorbereiten(); // falls das Modell noch lädt: warten (Fortschritt wird angezeigt)
      this.onStatus({ phase: 'erkennen' });
      const text = await this._send({ type: 'run', audio }, [audio.buffer]);
      return aufraeumen(text);
    } catch (err) {
      if (err.message !== 'Abgebrochen') merkeFehler(err.message);
      throw err;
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
