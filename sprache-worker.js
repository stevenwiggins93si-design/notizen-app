// Whisper-Spracherkennung im Hintergrund-Thread (läuft komplett im Browser).
// Nachgeladen werden nur Programmbibliothek (jsdelivr) und Sprachmodell.
// Das Modell liegt neben der App unter ./models/ (schnell über GitHub Pages);
// nur falls es dort fehlt, kommt es von Hugging Face (dort oft sehr langsam).
// Die Aufnahme selbst verlässt das Gerät nie.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';

const MODELL = 'onnx-community/whisper-base';

env.allowLocalModels = true;
env.localModelPath = new URL('./models/', self.location.href).href;
env.allowRemoteModels = true;
env.useBrowserCache = true; // Modell nach dem ersten Laden aus dem Browser-Speicher

let asrPromise = null;
const fortschritt = new Map(); // Datei -> { loaded, total }

function laden() {
  if (!asrPromise) {
    asrPromise = pipeline('automatic-speech-recognition', MODELL, {
      device: 'wasm',
      dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
      progress_callback: (p) => {
        if (p.status === 'progress' && p.total) {
          fortschritt.set(p.file, { loaded: p.loaded, total: p.total });
          let loaded = 0, total = 0;
          for (const f of fortschritt.values()) { loaded += f.loaded; total += f.total; }
          postMessage({ type: 'progress', loaded, total });
        }
      },
    }).catch((err) => {
      asrPromise = null; // nächster Versuch lädt neu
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
