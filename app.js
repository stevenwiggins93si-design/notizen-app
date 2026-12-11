'use strict';

/* ---------- Daten ---------- */

const STORAGE_KEY = 'notizen.v1';
const HORIZONS = [
  { id: 'kurz', label: 'Kurz' },
  { id: 'mittel', label: 'Mittel' },
  { id: 'lang', label: 'Lang' },
];

const emptyState = () => ({ version: 1, tasks: [], projects: [], lastBackup: null });

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyState();
    return normalize(JSON.parse(raw));
  } catch (e) {
    console.error('Laden fehlgeschlagen', e);
    return emptyState();
  }
}

/** Prüft und bereinigt Daten (auch beim Laden einer Sicherung). Wirft bei unbrauchbaren Daten. */
function normalize(data) {
  if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.projects)) {
    throw new Error('Keine gültige Notizen-Sicherung');
  }
  const projects = data.projects
    .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
    .map((p) => ({ id: p.id, name: p.name.slice(0, 40) }));
  const projectIds = new Set(projects.map((p) => p.id));
  const tasks = data.tasks
    .filter((t) => t && typeof t.id === 'string' && typeof t.text === 'string')
    .map((t) => ({
      id: t.id,
      text: t.text.slice(0, 200),
      horizon: HORIZONS.some((h) => h.id === t.horizon) ? t.horizon : 'kurz',
      project: projectIds.has(t.project) ? t.project : null,
      prio: !!t.prio,
      done: !!t.done,
      createdAt: Number(t.createdAt) || Date.now(),
      doneAt: t.done ? Number(t.doneAt) || Date.now() : null,
    }));
  return { version: 1, tasks, projects, lastBackup: data.lastBackup || null };
}

let state = loadState();

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    alert('Speichern fehlgeschlagen: ' + e.message);
  }
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const projectName = (id) => state.projects.find((p) => p.id === id)?.name ?? '';

/* ---------- Ansicht-Zustand (wird nicht gespeichert) ---------- */

const view = {
  horizon: 'kurz',
  project: 'all', // 'all' | 'none' | Projekt-ID
  showDone: false,
};

/* ---------- Rückgängig ---------- */

let undoSnapshot = null;
let toastTimer = null;
const $ = (id) => document.getElementById(id);

function withUndo(message, change) {
  undoSnapshot = JSON.stringify(state);
  change();
  save();
  render();
  $('toast-text').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 5000);
}
function hideToast() {
  $('toast').hidden = true;
  undoSnapshot = null;
}
$('toast-undo').addEventListener('click', () => {
  if (undoSnapshot) {
    state = JSON.parse(undoSnapshot);
    save();
    render();
  }
  hideToast();
});

/* ---------- Darstellung ---------- */

function matchesFilter(t) {
  if (t.horizon !== view.horizon) return false;
  if (view.project === 'all') return true;
  if (view.project === 'none') return t.project === null;
  return t.project === view.project;
}

function render() {
  if (view.project !== 'all' && view.project !== 'none' && !state.projects.some((p) => p.id === view.project)) {
    view.project = 'all';
  }
  renderTabs();
  renderChips();

  const visible = state.tasks.filter(matchesFilter);
  const open = visible
    .filter((t) => !t.done)
    .sort((a, b) => (b.prio - a.prio) || (a.createdAt - b.createdAt));
  const done = visible.filter((t) => t.done).sort((a, b) => b.doneAt - a.doneAt);

  fillList($('list'), open);
  $('empty').hidden = open.length > 0;

  $('done-section').hidden = done.length === 0;
  $('done-count').textContent = done.length;
  $('done-toggle').setAttribute('aria-expanded', String(view.showDone));
  $('done-list').hidden = !view.showDone;
  $('clear-done').hidden = !view.showDone;
  fillList($('done-list'), done);
}

function renderTabs() {
  const tabs = $('tabs');
  tabs.replaceChildren(
    ...HORIZONS.map((h) => {
      const n = state.tasks.filter((t) => !t.done && t.horizon === h.id &&
        (view.project === 'all' || (view.project === 'none' ? t.project === null : t.project === view.project))).length;
      const b = document.createElement('button');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(view.horizon === h.id));
      b.append(h.label);
      const c = document.createElement('span');
      c.className = 'count';
      c.textContent = n;
      b.append(c);
      b.addEventListener('click', () => { view.horizon = h.id; render(); });
      return b;
    })
  );
}

function chip(label, active, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'chip' + (active ? ' active' : '');
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

function renderChips() {
  const chips = [chip('Alle', view.project === 'all', () => { view.project = 'all'; render(); })];
  for (const p of [...state.projects].sort((a, b) => a.name.localeCompare(b.name, 'de'))) {
    chips.push(chip(p.name, view.project === p.id, () => { view.project = p.id; render(); }));
  }
  if (state.projects.length && state.tasks.some((t) => t.project === null)) {
    chips.push(chip('Ohne Projekt', view.project === 'none', () => { view.project = 'none'; render(); }));
  }
  chips.push(chip('+ Projekt', false, () => {
    const id = addProject();
    if (id) { view.project = id; render(); }
  }));
  $('chips').replaceChildren(...chips);
}

function fillList(ul, tasks) {
  ul.replaceChildren(...tasks.map(taskItem));
}

function taskItem(t) {
  const li = document.createElement('li');
  li.className = 'item' + (t.done ? ' done' : '');

  const bg = document.createElement('div');
  bg.className = 'item-bg';
  bg.textContent = 'Löschen';

  const row = document.createElement('div');
  row.className = 'item-row';

  const check = document.createElement('button');
  check.className = 'check' + (t.prio && !t.done ? ' prio' : '');
  check.setAttribute('aria-label', t.done ? 'Wieder öffnen' : 'Abhaken');
  check.addEventListener('click', () => toggleDone(t.id));

  const text = document.createElement('span');
  text.className = 'item-text';
  text.textContent = t.text;
  if (t.project && view.project === 'all') {
    const meta = document.createElement('span');
    meta.className = 'item-meta';
    meta.textContent = projectName(t.project);
    text.append(meta);
  }
  text.addEventListener('click', () => { if (!row.dataset.swiped) openEdit(t.id); });

  row.append(check, text);
  if (t.prio && !t.done) {
    const dot = document.createElement('span');
    dot.className = 'prio-dot';
    dot.title = 'Wichtig';
    row.append(dot);
  }
  li.append(bg, row);
  enableSwipe(row, () => deleteTask(t.id));
  return li;
}

/* ---------- Wischen zum Löschen ---------- */

function enableSwipe(row, onDelete) {
  let startX = 0, startY = 0, dx = 0, active = false, decided = false;
  const THRESHOLD = 110;

  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = e.clientX; startY = e.clientY; dx = 0;
    active = true; decided = false;
    delete row.dataset.swiped;
  });
  row.addEventListener('pointermove', (e) => {
    if (!active) return;
    const mx = e.clientX - startX, my = e.clientY - startY;
    if (!decided) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      decided = true;
      if (Math.abs(my) > Math.abs(mx) || mx > 0) { active = false; return; }
      row.classList.add('dragging');
      row.parentElement.classList.add('swiping');
      row.setPointerCapture(e.pointerId);
    }
    dx = Math.min(0, mx);
    row.style.transform = `translateX(${dx}px)`;
  });
  const end = () => {
    if (!active) return;
    active = false;
    row.classList.remove('dragging');
    if (decided) {
      row.dataset.swiped = '1';
      setTimeout(() => delete row.dataset.swiped, 50);
    }
    if (dx < -THRESHOLD) {
      row.style.transform = 'translateX(-100%)';
      setTimeout(onDelete, 180);
    } else {
      row.style.transform = '';
      setTimeout(() => row.parentElement?.classList.remove('swiping'), 200);
    }
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);
}

/* ---------- Aktionen ---------- */

function addTask(text) {
  text = text.trim();
  if (!text) return;
  state.tasks.push({
    id: uid(),
    text,
    horizon: view.horizon,
    project: view.project === 'all' || view.project === 'none' ? null : view.project,
    prio: false,
    done: false,
    createdAt: Date.now(),
    doneAt: null,
  });
  save();
  render();
}

function toggleDone(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  t.done = !t.done;
  t.doneAt = t.done ? Date.now() : null;
  save();
  render();
}

function deleteTask(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  withUndo(`„${t.text.slice(0, 30)}“ gelöscht`, () => {
    state.tasks = state.tasks.filter((x) => x.id !== id);
  });
}

function addProject() {
  const name = (prompt('Name des neuen Projekts:') || '').trim().slice(0, 40);
  if (!name) return null;
  const existing = state.projects.find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (existing) return existing.id;
  const id = uid();
  state.projects.push({ id, name });
  save();
  return id;
}

$('add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  addTask($('add-input').value);
  $('add-input').value = '';
});

$('done-toggle').addEventListener('click', () => { view.showDone = !view.showDone; render(); });

$('clear-done').addEventListener('click', () => {
  const ids = new Set(state.tasks.filter((t) => t.done && matchesFilter(t)).map((t) => t.id));
  if (!ids.size) return;
  withUndo(`${ids.size} erledigte gelöscht`, () => {
    state.tasks = state.tasks.filter((t) => !ids.has(t.id));
  });
});

/* ---------- Bearbeiten ---------- */

const editDialog = $('edit-dialog');
let editing = null; // Kopie der Aufgabe während der Bearbeitung

function openEdit(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  editing = { ...t };
  $('edit-text').value = t.text;
  $('edit-prio').checked = t.prio;
  renderEditControls();
  editDialog.showModal();
}

function renderEditControls() {
  $('edit-horizon').replaceChildren(...HORIZONS.map((h) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = h.label;
    b.setAttribute('aria-pressed', String(editing.horizon === h.id));
    b.addEventListener('click', () => { editing.horizon = h.id; renderEditControls(); });
    return b;
  }));
  const chips = [chip('Kein Projekt', editing.project === null, () => { editing.project = null; renderEditControls(); })];
  for (const p of state.projects) {
    chips.push(chip(p.name, editing.project === p.id, () => { editing.project = p.id; renderEditControls(); }));
  }
  chips.push(chip('+ Projekt', false, () => {
    const id = addProject();
    if (id) { editing.project = id; renderEditControls(); render(); }
  }));
  $('edit-project').replaceChildren(...chips);
}

$('edit-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('edit-text').value.trim();
  if (!text) { $('edit-text').focus(); return; }
  const t = state.tasks.find((x) => x.id === editing.id);
  if (t) {
    Object.assign(t, { text, horizon: editing.horizon, project: editing.project, prio: $('edit-prio').checked });
    save();
  }
  editDialog.close();
  render();
});
$('edit-cancel').addEventListener('click', () => editDialog.close());
$('edit-delete').addEventListener('click', () => {
  editDialog.close();
  deleteTask(editing.id);
});
editDialog.addEventListener('click', (e) => { if (e.target === editDialog) editDialog.close(); });

/* ---------- Einstellungen ---------- */

const settingsDialog = $('settings-dialog');

$('btn-settings').addEventListener('click', () => { renderSettings(); settingsDialog.showModal(); });
$('settings-close').addEventListener('click', () => settingsDialog.close());
settingsDialog.addEventListener('click', (e) => { if (e.target === settingsDialog) settingsDialog.close(); });

function renderSettings() {
  const items = [...state.projects].sort((a, b) => a.name.localeCompare(b.name, 'de')).map((p) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = p.name;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = state.tasks.filter((t) => t.project === p.id && !t.done).length + ' offen';
    const ren = document.createElement('button');
    ren.textContent = 'Umbenennen';
    ren.addEventListener('click', () => {
      const v = (prompt('Neuer Name:', p.name) || '').trim().slice(0, 40);
      if (v) { p.name = v; save(); render(); renderSettings(); }
    });
    const del = document.createElement('button');
    del.textContent = 'Löschen';
    del.className = 'danger';
    del.addEventListener('click', () => {
      if (!confirm(`Projekt „${p.name}“ löschen?\nDie Aufgaben bleiben erhalten, nur ohne Projekt.`)) return;
      state.projects = state.projects.filter((x) => x.id !== p.id);
      state.tasks.forEach((t) => { if (t.project === p.id) t.project = null; });
      save(); render(); renderSettings();
    });
    li.append(name, n, ren, del);
    return li;
  });
  $('proj-list').replaceChildren(...items);

  $('last-backup').textContent = state.lastBackup
    ? 'Letzte Sicherung: ' + new Date(state.lastBackup).toLocaleDateString('de-DE')
    : 'Noch keine Sicherung gespeichert.';

  const total = state.tasks.length;
  $('storage-info').textContent = `${total} Aufgabe${total === 1 ? '' : 'n'}, ${state.projects.length} Projekt${state.projects.length === 1 ? '' : 'e'} auf diesem Gerät.`;
}

$('proj-add-settings').addEventListener('click', () => { if (addProject()) { render(); renderSettings(); } });

$('btn-export').addEventListener('click', () => {
  state.lastBackup = Date.now();
  save();
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `notizen-sicherung-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  renderSettings();
});

$('btn-import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = normalize(JSON.parse(await file.text()));
    if (!confirm(`Sicherung laden?\nSie enthält ${data.tasks.length} Aufgaben.\nDeine aktuellen Aufgaben werden dadurch ersetzt.`)) return;
    state = data;
    save();
    render();
    renderSettings();
    alert('Sicherung geladen.');
  } catch (err) {
    alert('Die Datei konnte nicht geladen werden: ' + err.message);
  }
});

/* ---------- Sprachnotiz (Whisper im Browser, Code in sprache.js) ---------- */

const micBtn = $('mic-btn');
const addInput = $('add-input');
const PLACEHOLDER = addInput.placeholder;
let sprache = null; // wird erst beim ersten Tippen geladen

function micStatus(s) {
  if (s.phase === 'laden' && sprache?.nimmtAuf) return; // Modell lädt still während der Aufnahme
  micBtn.classList.toggle('rec', s.phase === 'aufnahme');
  micBtn.classList.toggle('busy', s.phase === 'laden' || s.phase === 'erkennen');
  micBtn.setAttribute('aria-label', s.phase === 'aufnahme' ? 'Aufnahme beenden' : 'Sprachnotiz aufnehmen');
  if (s.phase === 'aufnahme') addInput.placeholder = 'Ich höre zu … zum Beenden 🎤 tippen';
  else if (s.phase === 'laden' && !sprache?.nimmtAuf) addInput.placeholder = `Sprachmodell lädt … ${s.prozent ?? 0} %`;
  else if (s.phase === 'erkennen') addInput.placeholder = 'Wird erkannt …';
  else if (s.phase === 'bereit') addInput.placeholder = PLACEHOLDER;
}

async function micStoppen() {
  try {
    const text = await sprache.stop();
    if (text) {
      addInput.value = (addInput.value ? addInput.value.trimEnd() + ' ' : '') + text;
      addInput.focus();
    } else {
      addInput.placeholder = 'Nichts verstanden – nochmal versuchen';
      setTimeout(() => { if (!sprache.nimmtAuf) addInput.placeholder = PLACEHOLDER; }, 2500);
    }
  } catch (err) {
    micStatus({ phase: 'bereit' });
    alert('Spracherkennung fehlgeschlagen: ' + err.message);
  }
}

micBtn.addEventListener('click', async () => {
  try {
    if (!sprache) {
      const mod = await import('./sprache.js');
      if (!mod.modellSchonGeladen() &&
          !confirm('Für die Spracherkennung wird einmalig ein Sprachmodell geladen (ca. 80 MB, am besten im WLAN).\n\nDeine Aufnahmen bleiben auf dem Handy und werden nicht hochgeladen.\n\nJetzt laden?')) return;
      sprache = new mod.Sprache({ onStatus: micStatus, onAutoStop: micStoppen });
    }
    if (sprache.nimmtAuf) await micStoppen();
    else await sprache.start();
  } catch (err) {
    micStatus({ phase: 'bereit' });
    const msg = err?.name === 'NotAllowedError'
      ? 'Kein Zugriff aufs Mikrofon. Bitte in den Browser-Einstellungen erlauben.'
      : 'Mikrofon konnte nicht gestartet werden: ' + (err?.message || err);
    alert(msg);
  }
});

micBtn.hidden = !(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && window.Worker);

/* ---------- Start ---------- */

render();

// Browser bitten, die Daten nicht automatisch zu löschen
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

// Offline-Betrieb
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
