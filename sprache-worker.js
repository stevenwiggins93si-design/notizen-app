// Whisper-Spracherkennung im Hintergrund-Thread (läuft komplett im Browser).
// Alles kommt von der eigenen Seite (GitHub Pages), nichts von fremden Servern:
//   ./vendor/  Programmbibliothek transformers.js 3.8.1 + Rechen-Engine (ONNX-Runtime, ~22 MB)
//   ./models/  Sprachmodell whisper-base q8 (~77 MB)
// Beides wird nach dem ersten Laden im Browser-Speicher gehalten.
// Die Aufnahme selbst verlässt das Gerät nie.
import { pipeline, env } from './vendor/transformers.min.js';

const MODELL = 'onnx-community/whisper-base';
const VENDOR = new URL('./vendor/', self.location.href).href;
const ENGINE = VENDOR + 'ort-wasm-simd-threaded.jsep.wasm';

// Modell wie von einem eigenen "Hugging Face" laden: ./models/<modell>/<datei>
// (so legt transformers.js die Dateien in seinen Cache "transformers-cache")
env.allowLocalModels = false;
env.allowRemoteModels = true;
env.remoteHost = new URL('./models/', self.location.href).href;
env.remotePathTemplate = '{model}/';
env.useBrowserCache = true;
env.backends.onnx.wasm.wasmPaths = VENDOR;

let asrPromise = null;

/** Rechen-Engine vorab laden – mit Fortschritt. Landet im Cache des Service Workers. */
async function engineLaden() {
  const res = await fetch(ENGINE);
  if (!res.ok) throw new Error(`Rechen-Engine nicht erreichbar (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 21596019;
  const reader = res.body.getReader();
  let loaded = 0, letzte = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    loaded += value.length;
    const p = Math.min(100, Math.round((loaded / total) * 100));
    if (p !== letzte) { letzte = p; postMessage({ type: 'progress', teil: 'engine', prozent: p }); }
  }
}

function laden() {
  if (!asrPromise) {
    const fortschritt = new Map(); // Datei -> { loaded, total }
    let gestartet = false;
    asrPromise = engineLaden()
      .then(() => pipeline('automatic-speech-recognition', MODELL, {
        device: 'wasm',
        dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) {
            fortschritt.set(p.file, { loaded: p.loaded, total: p.total });
            let loaded = 0, total = 0;
            for (const f of fortschritt.values()) { loaded += f.loaded; total += f.total; }
            postMessage({ type: 'progress', teil: 'modell', prozent: Math.round((loaded / total) * 100) });
          }
          // Alle Dateien da -> Modell wird im Speicher aufgebaut (kann am Handy etwas dauern)
          if (p.status === 'done' && !gestartet && fortschritt.has('onnx/decoder_model_merged_quantized.onnx') &&
              [...fortschritt.values()].every((f) => f.loaded >= f.total)) {
            gestartet = true;
            postMessage({ type: 'init' });
          }
        },
      }))
      .catch((err) => {
        asrPromise = null; // nächster Versuch lädt neu (Fertiges kommt dann aus dem Speicher)
        throw err;
      });
  }
  return asrPromise;
}

self.onmessage = async ({ data }) => {
  const { id } = data;
  try {
    const asr = await laden();
    if (data.type === 'load') {
      postMessage({ type: 'ready', id });
      return;
    }
    if (data.type === 'run') {
      postMessage({ type: 'busy', id });
      const out = await asr(data.audio, { language: 'german', task: 'transcribe', chunk_length_s: 30 });
      postMessage({ type: 'result', id, text: (out.text || '').trim() });
    }
  } catch (err) {
    postMessage({ type: 'error', id, message: String(err?.message || err) });
  }
};

// Unerwartete Fehler nicht verschlucken
self.addEventListener('unhandledrejection', (e) => {
  postMessage({ type: 'fatal', message: String(e.reason?.message || e.reason) });
});
