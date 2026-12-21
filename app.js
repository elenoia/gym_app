/**
 * Hauptlogik der App.
 *
 * Speicherung: alles in localStorage unter "gym.v1.*"-Keys.
 * Wenn localStorage nicht verfügbar ist (Safari Private Mode etc.),
 * läuft alles über einen In-Memory-Fallback weiter — Workouts gehen
 * dann nur für die Session, aber die App stürzt nicht ab.
 */

(() => {
  // ─── Storage (defensiv, versioniert) ─────────────────
  const STORAGE_PREFIX = "gym.v1.";
  const memoryStore = new Map();
  let storageAvailable = (() => {
    try {
      const k = STORAGE_PREFIX + "_probe";
      localStorage.setItem(k, "1");
      localStorage.removeItem(k);
      return true;
    } catch {
      return false;
    }
  })();

  function storageGet(key) {
    const fullKey = STORAGE_PREFIX + key;
    if (storageAvailable) {
      try { return localStorage.getItem(fullKey); }
      catch { storageAvailable = false; }
    }
    return memoryStore.has(fullKey) ? memoryStore.get(fullKey) : null;
  }
  function storageSet(key, value) {
    const fullKey = STORAGE_PREFIX + key;
    if (storageAvailable) {
      try { localStorage.setItem(fullKey, value); return; }
      catch { storageAvailable = false; }
    }
    memoryStore.set(fullKey, value);
  }
  function storageRemove(key) {
    const fullKey = STORAGE_PREFIX + key;
    if (storageAvailable) {
      try { localStorage.removeItem(fullKey); }
      catch { storageAvailable = false; }
    }
    memoryStore.delete(fullKey);
  }

  // Einmalige Migration: alte unversionierte Keys übernehmen.
  (function migrate() {
    if (!storageAvailable) return;
    const old = ["gym.settings", "gym.history", "gym.lastWeights"];
    for (const oldKey of old) {
      try {
        const val = localStorage.getItem(oldKey);
        if (val == null) continue;
        const newKey = STORAGE_PREFIX + oldKey.replace("gym.", "");
        if (localStorage.getItem(newKey) == null) {
          localStorage.setItem(newKey, val);
        }
        localStorage.removeItem(oldKey);
      } catch { /* ignore */ }
    }
  })();

  function loadJSON(key, fallback) {
    const raw = storageGet(key);
    if (raw == null) return fallback;
    try { return JSON.parse(raw); }
    catch { return fallback; }
  }
  function saveJSON(key, value) {
    storageSet(key, JSON.stringify(value));
  }

  // ─── Schema-Migration (v1 → v2) ──────────────────────
  // v2: jede Session trägt eine stabile `id` (statt `date` als Schlüssel), der
  // Verlauf wird nicht mehr auf 100 Einträge gekappt.
  // Sicherheitsnetz: VOR der ersten Migration werden die Rohdaten unverändert
  // nach `gym.v1.backup.v1` kopiert (einmalig, wird nie überschrieben).
  // Bewusst direkt über localStorage + try/catch: ein Quota-Fehler beim Backup
  // darf die App nicht in den In-Memory-Modus kippen (storageSet würde das).
  const SCHEMA_VERSION = 2;
  function newSessionId() {
    return "s_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  // Ergänzt fehlende/doppelte IDs (idempotent). Liefert true, wenn etwas geändert wurde.
  function ensureSessionIds(history) {
    let changed = false;
    const seen = new Set();
    for (const s of history) {
      if (!s || typeof s !== "object") continue;
      if (typeof s.id !== "string" || !s.id || seen.has(s.id)) { s.id = newSessionId(); changed = true; }
      seen.add(s.id);
    }
    return changed;
  }
  (function migrateSchema() {
    const current = parseInt(storageGet("schema") || "1", 10) || 1;
    if (current >= SCHEMA_VERSION) return;
    if (storageAvailable) {
      try {
        const backupKey = STORAGE_PREFIX + "backup.v1";
        if (localStorage.getItem(backupKey) == null) {
          const raw = { createdAt: new Date().toISOString(), schema: current };
          for (const k of ["settings", "history", "lastWeights", "activeSession", "userNotes"]) {
            raw[k] = localStorage.getItem(STORAGE_PREFIX + k); // roh, unverändert (String oder null)
          }
          localStorage.setItem(backupKey, JSON.stringify(raw));
        }
      } catch { /* Backup nicht möglich (Quota) → Migration ist ohnehin verlustfrei */ }
    }
    loadHistory(); // vergibt fehlende IDs und speichert sie (siehe loadHistory)
    storageSet("schema", String(SCHEMA_VERSION));
  })();

  // ─── State ───────────────────────────────────────────
  const state = {
    currentDay: null,
    workout: null,
    timer: null,
    settings: loadSettings()
  };

  // ─── DOM-Refs ────────────────────────────────────────
  const $ = (sel) => document.querySelector(sel);
  const views = {
    home: $("#view-home"),
    workout: $("#view-workout"),
    settings: $("#view-settings"),
    calendar: $("#view-calendar"),
    exercise: $("#view-exercise"),
    sessionEditor: $("#view-session-editor"),
    stats: $("#view-stats"),
    impro: $("#view-impro")
  };

  // ─── Inline-Icons (stroke-based, currentColor) ───────
  const ICONS = {
    back:  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`,
    chevR: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`,
    chevD: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
    check: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    plus:  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
    minus: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
    swap:  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 2 21 6 17 10"/><path d="M3 6h18"/><polyline points="7 14 3 18 7 22"/><path d="M21 18H3"/></svg>`,
    skip:  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>`,
    trend: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/></svg>`,
    info:  `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16"/><circle cx="12" cy="7.8" r="0.4" fill="currentColor"/></svg>`,
    play:  `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor"><polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/></svg>`,
    undo:  `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M4 9h11a5 5 0 0 1 0 10h-4"/></svg>`,
    trash: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>`,
    // Batterie-Glyph für „Weniger Energie" (leerer Ladestand).
    energy: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="16" height="10" rx="2.5"/><line x1="21" y1="10" x2="21" y2="14"/><line x1="5.5" y1="12" x2="8.5" y2="12"/></svg>`,
  };

  // Mascot fürs Plan-Badge — nach Reihenfolge A/B/C/D, danach zyklisch.
  const MASCOT_KEYS = ["A", "B", "C", "D"];
  // Kleine Figur, die Gewichte stemmt („Training läuft") — statt Blink-Punkt.
  const LIFT_FIGURE = `<svg viewBox="0 0 40 40" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="20" cy="15" r="3.6" fill="currentColor" stroke="none"/>
    <path d="M20 19v9M20 28l-4.5 8M20 28l4.5 8" stroke="var(--text)" stroke-width="2.4"/>
    <g class="lift"><path d="M17 21L11 7M23 21l6-14M6 6h28" stroke="var(--text)" stroke-width="2.2"/>
    <rect x="3" y="2.5" width="4" height="7" rx="1.2" fill="currentColor" stroke="none"/><rect x="33" y="2.5" width="4" height="7" rx="1.2" fill="currentColor" stroke="none"/></g></svg>`;
  function mascotFor(idx) {
    return (typeof MASCOTS !== "undefined" && MASCOTS[MASCOT_KEYS[idx % 4]]) || "";
  }
  // "Beine, Brust" → "Beine · Brust"
  function dotted(s) { return String(s || "").replace(/\s*,\s*/g, " · "); }

  // ─── Settings ────────────────────────────────────────
  function loadSettings() {
    const defaults = { sound: true, vibration: true, defaultRest: 90, name: "" };
    // Ton, Vibration und Standard-Pause sind keine Einstellungen mehr: Ton und
    // Vibration immer an, Pausen kommen aus den Plänen (90 s nur als Rückfall).
    // Früher gespeicherte Werte werden deshalb hier überschrieben.
    return { ...defaults, ...loadJSON("settings", {}), sound: true, vibration: true, defaultRest: 90 };
  }
  function saveSettings() { saveJSON("settings", state.settings); }

  // ─── Verlauf ─────────────────────────────────────────
  // Liest den Verlauf; Sessions ohne ID (Altbestand, Import) bekommen eine und
  // werden sofort zurückgeschrieben — so ist die ID über Reloads hinweg stabil.
  function loadHistory() {
    const h = loadJSON("history", []);
    if (!Array.isArray(h)) return [];
    if (ensureSessionIds(h)) saveJSON("history", h);
    return h;
  }
  function saveHistory(h)     { saveJSON("history", h); }
  function loadLastWeights()  { return loadJSON("lastWeights", {}); }
  function saveLastWeights(w) { saveJSON("lastWeights", w); }

  // ─── Aktive Session (durchführungs-gebunden) ─────────
  // Spiegelt die GERADE laufende Einheit (state.workout) in localStorage, damit
  // ein Reload mitten im Training nichts verliert. WICHTIG: rein session-/
  // durchführungs-gebunden — der Plan (plan.js) wird nie verändert. Eine NEUE
  // Einheit überschreibt den Key (startWorkout), Beenden/Abbrechen löschen ihn.
  // Dadurch sind spontane Anpassungen (Skip/Hinzufügen) automatisch „nur heute".
  function saveActiveSession() {
    if (!state.workout) return;
    saveJSON("activeSession", state.workout);
  }
  function clearActiveSession() { storageRemove("activeSession"); }
  // Lädt eine unterbrochene Einheit zurück — defensiv: nur wenn der Tag noch
  // existiert und mindestens eine bekannte Übung übrig bleibt.
  function loadActiveSession() {
    const w = loadJSON("activeSession", null);
    if (!w || typeof w !== "object" || !PLAN[w.day] || !Array.isArray(w.exercises)) return null;
    // Übungen mit zwischenzeitlich entfernter ID aussortieren (Render greift
    // direkt auf EXERCISES[id].name/.svg zu und würde sonst crashen).
    // Leere Impro-Slots (Platzhalter) bleiben erhalten, damit eine unterbrochene
    // Zusammenstellung den Reload übersteht.
    w.exercises = w.exercises.filter(ex => ex && (ex.placeholder || EXERCISES[ex.id]));
    if (!w.exercises.length) return null;
    // Warm-up auf das aktuelle Format bringen (ältere aktive Session).
    w.warmup = normalizeWarmup(w.warmup, w.warmupDone);
    delete w.warmupDone;
    // Session-Marker defensiv (alte aktive Session ohne Feld).
    if (!w.flags || typeof w.flags !== "object") w.flags = defaultFlags();
    // Start-/Aktivitäts-Zeitpunkt defensiv (alte aktive Session ohne Felder).
    if (!Number.isFinite(w.startedAt)) w.startedAt = Date.now();
    if (!Number.isFinite(w.lastActivityAt)) w.lastActivityAt = w.startedAt;
    return w;
  }

  // Merkt den Zeitpunkt der letzten echten Eingabe (Satz abgehakt, Wert
  // geändert …). Daraus leitet sich ab, zu welchem TAG ein Training gehört,
  // wenn es erst später beendet wird. Reines Rendern zählt bewusst nicht.
  function touchWorkout() {
    if (state.workout) state.workout.lastActivityAt = Date.now();
  }
  // Kalendertag (YYYY-MM-DD, lokal), dem das laufende Training zugeordnet ist.
  function workoutActivityDay(w) {
    const t = (w && (w.lastActivityAt || w.startedAt)) || Date.now();
    return ymdKey(new Date(t));
  }
  // Liegengeblieben = letzte Aktivität an einem früheren Tag als heute.
  function isStaleWorkout(w) {
    return !!w && workoutActivityDay(w) < ymdKey(new Date());
  }
  // Editierbare Notizen pro Übung (global, nicht pro Session): { exId: "text" }
  function loadUserNotes()    { return loadJSON("userNotes", {}); }
  function saveUserNotes(n)   { saveJSON("userNotes", n); }
  // Effektive Notiz = gespeicherte Notiz, sonst vorbelegter Default.
  function getUserNote(exId) {
    const stored = loadUserNotes()[exId];
    if (stored != null) return stored;
    return EXERCISES[exId]?.noteDefault ?? "";
  }
  function setUserNote(exId, text) {
    const notes = loadUserNotes();
    notes[exId] = text;
    saveUserNotes(notes);
  }

  // Minimal-Escape für Text, der in HTML/Textarea landet.
  // Escape für Text UND Attribut-Kontexte (deckt auch Quotes ab). Wichtig für
  // alles, was aus dem Speicher/Import stammt und per innerHTML gerendert wird.
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getLastSessionForDay(day) {
    const history = loadHistory();
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].day === day) return history[i];
    }
    return null;
  }

  function formatLastDone(day) {
    const last = getLastSessionForDay(day);
    if (!last) return "Noch nicht trainiert";
    const date = new Date(last.date);
    // Kalendertage statt 24-h-Fenster: gestern Abend ist „gestern", nicht „heute".
    const now = new Date();
    const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((startOf(now) - startOf(date)) / 86400000);
    if (days === 0) return "Heute trainiert";
    if (days === 1) return "Gestern trainiert";
    if (days < 7) return `Vor ${days} Tagen`;
    return date.toLocaleDateString("de-DE", { day: "numeric", month: "short" });
  }

  // ─── Navigation ──────────────────────────────────────
  function showView(name) {
    Object.values(views).forEach(v => v.classList.remove("active"));
    views[name].classList.add("active");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // ─── Tonnage / Volumen / PR-Helfer ───────────────────
  // FORMEL (Gesamtgewicht / „bewegt"):
  //
  //     Volumen = Σ über alle ABGEHAKTEN Sätze von  Gewicht × Wiederholungen
  //
  // Sonderregeln (Punkt 3 des Umbaus):
  //   • Einseitige Übungen zählen PRO SEITE:
  //       – Gemeinsamer Wert (z. B. 4,5 kg × 12) = Last pro Seite, beidseitig
  //         ausgeführt → 4,5 × 12 × 2.
  //       – Getrennt geloggt (links/rechts) → linke + rechte Seite einzeln summiert.
  //   • Körpergewichts-Übungen (Liegestütze, Hyperextension …) tragen 0 kg zur
  //     kg-Summe bei — die Wiederholungen werden trotzdem gespeichert.
  //   • Sätze ohne gültiges Gewicht ODER ohne gültige Wdh. zählen 0.
  //   • Nicht abgehakte Sätze zählen 0.
  //
  // Maßgeblich ist, was im Satz GESPEICHERT wurde: ein Satz kann seine eigene
  // `unilateral`-Markierung mitführen (vom Logging gesetzt); fehlt sie, gelten
  // die Übungs-Metadaten als Fallback.
  function num(v) {
    if (v === "" || v == null) return NaN;
    return parseFloat(v);
  }
  function sideVolume(weight, reps) {
    const w = num(weight), r = num(reps);
    return (Number.isFinite(w) && Number.isFinite(r)) ? w * r : 0;
  }
  function setVolume(set, exMeta) {
    if (!set || !set.done) return 0;
    // Zeit-Übung (Haltedauer) trägt keine kg-Tonnage. Flag entweder am Satz
    // (gespeicherte Session) oder über die Übungs-Metadaten (laufendes Workout).
    if (set.metric === "duration" || (exMeta && exMeta.metric === "duration")) return 0;
    // Invertierte Übung (Gegengewicht ist keine bewegte Last) → 0 kg.
    if (set.inverse === true || (exMeta && exMeta.inverseProgression)) return 0;
    // Körpergewicht: keine kg-Tonnage (nur Wdh. werden geloggt).
    if (exMeta && exMeta.equipment === "Körpergewicht") return 0;
    // Getrennt geloggte Seiten (links/rechts): nur wenn der Satz explizit als
    // Split markiert ist ODER ein echtes L/R-GEWICHT trägt. Bewusst NUR am
    // Gewicht festgemacht (nicht an Wdh.): laufende Sätze haben leere
    // Gewichts-Platzhalter (""), aber vorbelegte Wdh. — eine Wdh.-basierte
    // Prüfung würde gemeinsame Sätze fälschlich als Split behandeln (→ 0).
    const hasSideWeight = Number.isFinite(num(set.weightL)) || Number.isFinite(num(set.weightR));
    if (set.split === true || hasSideWeight) {
      return sideVolume(set.weightL, set.repsL) + sideVolume(set.weightR, set.repsR);
    }
    // Gemeinsamer Wert; einseitig → pro Seite, also verdoppelt.
    const base = sideVolume(set.weight, set.reps);
    const unilateral = set.unilateral ?? (exMeta ? exMeta.unilateral : false);
    return unilateral ? base * 2 : base;
  }
  // Summiert die Tonnage über eine Übungsliste — geteilt von gespeicherter
  // Session (sessionTonnage) und laufendem Workout (currentWorkoutTonnage).
  function tonnageOf(exercises) {
    let t = 0;
    for (const ex of exercises) {
      const exMeta = EXERCISES[ex.id];
      for (const s of ex.sets) t += setVolume(s, exMeta);
    }
    return t;
  }
  function sessionTonnage(session) {
    return tonnageOf(session.exercises);
  }
  // Repräsentatives „schwerstes" Gewicht eines Satzes — für PR-Badges, Vorgaben
  // und Mini-Verlauf. Berücksichtigt gemeinsame und getrennte (L/R) Werte.
  function setTopWeight(set) {
    const vals = [set.weight, set.weightL, set.weightR].map(num).filter(Number.isFinite);
    return vals.length ? Math.max(...vals) : NaN;
  }
  // Repräsentativer Wert einer Übung für den „zuletzt"-Carry-Forward (lastWeights):
  //   • Zeit-Übung  → längste Haltedauer (Maximum der Sekunden)
  //   • invertiert  → niedrigstes Gegengewicht (beste Leistung)
  //   • normal      → schwerstes Gewicht
  // Liefert null, wenn kein abgehakter Satz einen gültigen Wert hat.
  function repValueForStore(ex) {
    const meta = EXERCISES[ex.id] || {};
    const done = ex.sets.filter(s => s.done);
    if (meta.metric === "duration") {
      const vals = done.map(s => num(s.duration)).filter(Number.isFinite);
      return vals.length ? Math.max(...vals) : null;
    }
    const vals = done.map(setTopWeight).filter(Number.isFinite);
    if (!vals.length) return null;
    return meta.inverseProgression ? Math.min(...vals) : Math.max(...vals);
  }
  function formatKg(n) {
    const rounded = Math.round(n);
    return rounded.toLocaleString("de-DE");
  }
  // ─── Home rendern ────────────────────────────────────
  function renderHome() {
    // Datums-Overline
    const now = new Date();
    const dateEl = $("#home-date");
    if (dateEl) {
      const wd = now.toLocaleDateString("de-DE", { weekday: "long" });
      const dm = now.toLocaleDateString("de-DE", { day: "numeric", month: "long" });
      dateEl.textContent = `${wd.charAt(0).toUpperCase()}${wd.slice(1)} · ${dm}`;
    }
    // Begrüßung ohne fest eingebauten Namen (die App wird von mehreren Personen
    // auf ihren eigenen Geräten genutzt). Name optional in den Einstellungen.
    const greetEl = $("#greeting");
    if (greetEl) {
      const h = now.getHours();
      const hello = h < 11 ? "Guten Morgen" : (h < 18 ? "Hallo" : "Guten Abend");
      const name = String(state.settings.name || "").trim();
      greetEl.textContent = name ? `${hello}, ${name}!` : `${hello}!`;
    }

    const keys = Object.keys(PLAN);
    // Schnellstart = Impro (nach Muskelgruppen); alle übrigen Pläne darunter.
    // Plan-Icons bleiben an ihrer Position in PLAN (A Hantel, B Dehnen, I Shuffle …).
    const todayKey = keys.find(k => PLAN[k].impro) || keys[0];
    const today = PLAN[todayKey];
    const iconFor = (k) => mascotFor(keys.indexOf(k));
    // Eine kurze Zeile: wann zuletzt — bzw. bei Impro ohne Verlauf ein Hinweis.
    const lastDone = formatLastDone(todayKey);
    const todayMeta = today.impro
      ? (getLastSessionForDay(todayKey) ? lastDone : "Übungen frei wählen")
      : `${today.exercises.length} Übungen · ${lastDone}`;

    // Schnellstart-Karte
    const todayHost = $("#home-today");
    todayHost.innerHTML = `
      <p class="section-label">Schnellstart</p>
      <button class="today-card" data-day="${todayKey}">
        <span class="today-top">
          <span class="today-mascot">${iconFor(todayKey)}</span>
          <span class="today-main">
            <span class="today-name">${escapeHtml(today.title)}</span>
            <span class="today-muscles">${escapeHtml(dotted(today.subtitle))}</span>
          </span>
        </span>
        <span class="today-foot">
          <span class="today-meta">${escapeHtml(todayMeta)}</span>
          <span class="today-go">${ICONS.play} Start</span>
        </span>
      </button>`;
    todayHost.querySelector(".today-card").addEventListener("click", () => startWorkout(todayKey));

    // Laufendes (pausiertes) Training ganz oben — Fortsetzen oder Beenden.
    renderActiveCard();

    // Recap der letzten Einheit
    renderRecap();

    // Weitere Pläne
    const plansHost = $("#home-plans");
    plansHost.innerHTML = `
      <p class="section-label rest-label-sec">Weitere Pläne</p>
      <div class="day-list">
        ${keys.filter(k => k !== todayKey).map(k => `
          <button class="day-card" data-day="${k}">
            <span class="day-badge">${iconFor(k)}</span>
            <span class="day-main">
              <span class="day-name">${escapeHtml(PLAN[k].title)}</span>
              <span class="day-muscles">${escapeHtml(dotted(PLAN[k].subtitle))}</span>
              <span class="day-last">${escapeHtml(formatLastDone(k))}</span>
            </span>
            <span class="day-chev">${ICONS.chevR}</span>
          </button>`).join("")}
      </div>`;
    plansHost.querySelectorAll(".day-card").forEach(btn =>
      btn.addEventListener("click", () => startWorkout(btn.dataset.day)));
  }

  // „Training läuft"-Karte auf Home (nur wenn eine Einheit offen ist).
  function renderActiveCard() {
    const host = $("#home-active");
    if (!host) return;
    const w = state.workout;
    if (!w) { host.innerHTML = ""; return; }
    const title = PLAN[w.day] ? PLAN[w.day].title : w.day;
    // Fortschritt als Ring: erledigte Übungen (alle Sätze abgehakt) von allen
    // echten, nicht übersprungenen Übungen.
    const real = w.exercises.filter(ex => !ex.placeholder && !ex.skipped);
    const doneEx = real.filter(ex => (ex.sets || []).length && ex.sets.every(s => s.done)).length;
    const total = real.length;
    const C = 2 * Math.PI * 32;
    const off = total ? C * (1 - doneEx / total) : C;
    const stale = isStaleWorkout(w);
    const when = stale
      ? `vom ${formatDayLabel(workoutActivityDay(w))}`
      : `seit ${new Date(w.startedAt).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} Uhr`;
    host.innerHTML = `
      <div class="active-card${stale ? " stale" : ""}">
        <div class="active-top">
          <div class="active-info">
            <span class="active-ovl"><span class="active-fig">${LIFT_FIGURE}</span>${stale ? "Noch offen" : "Training läuft"}</span>
            <span class="active-name">${escapeHtml(title)}</span>
            <span class="active-meta">${escapeHtml(when)}</span>
          </div>
          <div class="active-ring" role="img" aria-label="${doneEx} von ${total} Übungen erledigt">
            <svg viewBox="0 0 76 76" aria-hidden="true"><circle cx="38" cy="38" r="32" class="ring-track"/><circle cx="38" cy="38" r="32" class="ring-fill" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 38 38)"/></svg>
            <span>${doneEx}/${total}</span>
          </div>
        </div>
        <span class="active-actions">
          <button class="big-btn primary" id="active-resume">${ICONS.play} Fortsetzen</button>
          <button class="big-btn" id="active-finish">Beenden</button>
        </span>
      </div>`;
    $("#active-resume").addEventListener("click", resumeWorkout);
    $("#active-finish").addEventListener("click", () => promptFinish({ reason: "home" }));
  }

  // Zurück ins laufende Training.
  function resumeWorkout() {
    if (!state.workout) return;
    state.currentDay = state.workout.day;
    renderWorkout();
    showView("workout");
  }

  // "2025-12-15" → "Montag, 15. Dezember" (lokal, ohne Zeitzonen-Kippen).
  function formatDayLabel(ymd, opts = { weekday: "long", day: "numeric", month: "long" }) {
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("de-DE", opts);
  }
  // Kurzform für Buttons: "Mo., 15.12." bzw. "heute"/"gestern".
  function shortDayLabel(ymd) {
    const today = new Date();
    const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (ymd === ymdKey(today)) return "heute";
    if (ymd === ymdKey(yest)) return "gestern";
    return formatDayLabel(ymd, { weekday: "short", day: "numeric", month: "numeric" });
  }

  // „Diese Woche": Trainings und bewegte Last seit Montag — eine große Zahl pro Kachel.
  function renderRecap() {
    const host = $("#home-recap");
    if (!host) return;
    const history = loadHistory();
    if (!history.length) { host.innerHTML = ""; return; }
    const now = new Date();
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
    const week = history.filter(sess => new Date(sess.date) >= monday);
    const kg = week.reduce((sum, sess) => sum + sessionTonnage(sess), 0);
    const big = kg >= 1000
      ? { n: (kg / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 }), u: "t" }
      : { n: formatKg(kg), u: "kg" };
    host.innerHTML = `
      <p class="section-label rest-label-sec">Diese Woche</p>
      <div class="recap">
        <div class="recap-cell"><span class="recap-n">${week.length}</span><span class="recap-l">${week.length === 1 ? "Training" : "Trainings"}</span></div>
        <div class="recap-cell"><span class="recap-n accent">${escapeHtml(big.n)}<small> ${big.u}</small></span><span class="recap-l">bewegt</span></div>
      </div>`;
  }

  // Baut einen Übungs-Eintrag fürs laufende Workout. `spec` liefert sets/reps/rest
  // (aus dem Plan oder beim Tauschen aus der Original-Übung). Trägt den letzten
  // Stand pro Satz als Vorbelegung + „Zuletzt"-Hinweis mit — auch seitengetrennt.
  function buildWorkoutExercise(exId, spec, last, lastWeights) {
    const meta = EXERCISES[exId] || {};
    const lastEx = last ? last.exercises.find(e => e.id === exId) : null;
    // Vorbelegtes Gewicht: zuletzt benutzt → sonst hinterlegtes Startgewicht
    // (z. B. RDL 12 kg für die erste Einheit) → sonst leer.
    const defaultWeight = lastWeights[exId] ?? meta.startWeight ?? "";
    // Wdh. werden mit der geplanten Mindestzahl vorbelegt (z. B. 10 bei „10–12"),
    // als echter, editierbarer Wert — sonst bliebe das Feld leer und der Satz
    // würde mit 0 in die Summe eingehen. Letztes Mal hat Vorrang, falls erfasst.
    const defaultReps = spec.repsLow ?? 10;
    const setCount = spec.sets || 3;

    // Zeit-Übung: eigener, schlanker Satz-Aufbau (Sekunden statt Gewicht/Wdh.).
    if (meta.metric === "duration") {
      const defaultDuration = lastWeights[exId] ?? meta.startDuration ?? 30;
      return {
        id: exId,
        metric: "duration",
        unilateral: false,
        split: false,
        sets: Array.from({ length: setCount }, (_, i) => {
          const ls = lastEx?.sets?.[i] || {};
          return {
            duration: ls.duration ?? defaultDuration,
            durationBase: ls.duration ?? defaultDuration, // unreduzierter Zielwert
            manual: false,
            done: false,
            lastDuration: ls.duration ?? null
          };
        }),
        rest: (typeof spec.rest === "number" && spec.rest > 0) ? spec.rest : state.settings.defaultRest,
        repsLow: spec.repsLow ?? 8,
        repsHigh: spec.repsHigh ?? 12,
        expanded: false
      };
    }

    return {
      id: exId,
      metric: "weight",
      inverseProgression: !!meta.inverseProgression,
      unilateral: !!meta.unilateral,
      // Beim einseitigen Loggen Seiten getrennt — Vorgabe folgt dem letzten Mal.
      split: meta.unilateral ? !!(lastEx?.sets?.some(s => s && s.split)) : false,
      sets: Array.from({ length: setCount }, (_, i) => {
        const ls = lastEx?.sets?.[i] || {};
        return {
          weight:  ls.weight  ?? defaultWeight,
          reps:    ls.reps    ?? defaultReps,
          weightL: ls.weightL ?? "",
          repsL:   ls.repsL   ?? defaultReps,
          weightR: ls.weightR ?? "",
          repsR:   ls.repsR   ?? defaultReps,
          // Unreduzierte Zielwerte (für den Energie-Abschlag, idempotent).
          weightBase:  ls.weight  ?? defaultWeight,
          weightLBase: ls.weightL ?? "",
          weightRBase: ls.weightR ?? "",
          manual: false,
          done: false,
          // „Zuletzt"-Hinweise pro Satz (können null sein)
          lastWeight:  ls.weight  ?? null,
          lastReps:    ls.reps    ?? null,
          lastWeightL: ls.weightL ?? null,
          lastRepsL:   ls.repsL   ?? null,
          lastWeightR: ls.weightR ?? null,
          lastRepsR:   ls.repsR   ?? null
        };
      }),
      // rest: plan-spezifischer Wert ist Wahrheit. Settings-Default ist
      // nur Fallback, falls in plan.js keiner gesetzt ist.
      rest: (typeof spec.rest === "number" && spec.rest > 0) ? spec.rest : state.settings.defaultRest,
      repsLow: spec.repsLow ?? 8,
      repsHigh: spec.repsHigh ?? 12,
      expanded: false
    };
  }

  // ─── Workout starten ─────────────────────────────────
  async function startWorkout(dayKey, improIds) {
    // Läuft noch ein Training? Nie stillschweigend überschreiben — erst
    // abschließen (mit dem richtigen Tag), verwerfen oder dorthin zurück.
    if (state.workout) {
      const result = await promptFinish({ reason: "start" });
      if (result !== "saved" && result !== "discarded") return;
    }
    const day = PLAN[dayKey];
    // Impro: erst im Baukasten Übungen wählen, der startet dann mit der Auswahl.
    if (day.impro && !Array.isArray(improIds)) { openImproBuilder(dayKey); return; }
    const lastWeights = loadLastWeights();
    const last = getLastSessionForDay(dayKey);
    const now = Date.now();

    state.currentDay = dayKey;
    state.workout = {
      day: dayKey,
      startedAt: now,
      lastActivityAt: now,
      warmup: defaultWarmup(), // frische Auswahl pro Einheit (nicht klebrig)
      flags: defaultFlags(),   // Periode/Energie/krank — frisch pro Einheit
      impro: !!day.impro,
      // Impro: die im Baukasten gewählten Übungen (in Tipp-Reihenfolge).
      // Sonst: feste Plan-Übungen.
      exercises: day.impro
        ? improIds.map(id => buildImproExercise(day, id, last, lastWeights))
        : day.exercises.map(ex => buildWorkoutExercise(ex.id, ex, last, lastWeights))
    };

    saveActiveSession(); // überschreibt evtl. alte aktive Session → neue Einheit startet leer
    renderWorkout();
    showView("workout");
    // Beim Warm-up starten. Erst NACH showView: solange der Screen ausgeblendet
    // ist, greift scrollLeft nicht — sonst bleibt die Position vom letzten Training.
    const deck = $("#workout-deck");
    if (deck) {
      deck.scrollLeft = 0;
      requestAnimationFrame(() => { deck.scrollLeft = 0; updateActiveDot(); });
    }
  }

  // ─── Warm-up: Cardio und/oder Mobility (beides optional) ─
  // Nichts ist vorausgewählt. Pro Einheit: höchstens ein Cardio-Gerät
  // (Crossover/Laufband/Rudern, Distanz + Minuten) und beliebig viele
  // Mobility-Übungen aus dem Katalog (plan.js) plus eigenen Einträgen.
  // Laufendes Format (state.workout.warmup):
  //   { v: 2, cardio: null | {kind, distance, minutes}, mobility: [id, …] }
  // Ältere Formate ({mode, cardio} + warmupDone[]) rechnet normalizeWarmup um.
  function defaultWarmup() {
    return { v: 2, cardio: null, mobility: [] };
  }
  function normalizeWarmup(wu, legacyDone) {
    if (wu && wu.v === 2) {
      if (!Array.isArray(wu.mobility)) wu.mobility = [];
      if (wu.cardio && !cardioKind(wu.cardio.kind)) wu.cardio = null;
      return wu;
    }
    const out = defaultWarmup();
    if (wu && wu.mode === "cardio" && wu.cardio) {
      out.cardio = { kind: cardioKind(wu.cardio.kind) ? wu.cardio.kind : "rudern",
        distance: wu.cardio.distance ?? "", minutes: wu.cardio.minutes ?? "" };
    }
    if (Array.isArray(legacyDone)) {
      legacyDone.forEach((done, i) => { if (done && MOBILITY_ITEMS[i]) out.mobility.push(MOBILITY_ITEMS[i].id); });
    }
    return out;
  }
  function cardioKind(key) { return CARDIO_KINDS.find(k => k.key === key) || null; }
  function cardioUnit(kind) { return (cardioKind(kind) || {}).unit || "km"; }

  // Eigene Mobility-Übungen (global gespeichert, für spätere Einheiten).
  function loadCustomMobility() {
    const list = loadJSON("customMobility", []);
    return Array.isArray(list) ? list.filter(x => x && typeof x.id === "string" && typeof x.label === "string") : [];
  }
  function saveCustomMobility(list) { saveJSON("customMobility", list); }
  function allMobility() { return [...MOBILITY_ITEMS, ...loadCustomMobility().map(c => ({ ...c, custom: true }))]; }
  function mobilityLabel(id) { const m = allMobility().find(x => x.id === id); return m ? m.label : null; }

  // Zahl deutsch formatiert (Tausenderpunkt / Dezimalkomma), wie sonst auch.
  function numDe(n) {
    const v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString("de-DE") : "";
  }

  let mobilityOpen = false; // Mobility-Liste ausgeklappt? (nur Anzeige, nicht gespeichert)
  function renderWarmup() {
    const wu = state.workout.warmup = normalizeWarmup(state.workout.warmup);
    const content = $("#warmup-content");
    // Anzeige mit deutschem Dezimalkomma (Eingabe akzeptiert beides).
    const val = (v) => (v === "" || v == null) ? "" : escapeHtml(String(v).replace(".", ","));
    const c = wu.cardio;
    const cardioSeg = `<div class="seg wu-cardio" role="group" aria-label="Cardio-Gerät">
      ${CARDIO_KINDS.map(k => `<button class="${c && c.kind === k.key ? "on" : ""}" data-kind="${k.key}" aria-pressed="${!!(c && c.kind === k.key)}">${escapeHtml(k.label)}</button>`).join("")}
    </div>`;
    const cardioFields = c ? `<div class="cardio-fields">
        <label class="cardio-field">
          <span class="cardio-lbl">Distanz</span>
          <span class="cardio-input"><input class="val-input" type="text" inputmode="${cardioUnit(c.kind) === "m" ? "numeric" : "decimal"}" autocomplete="off" data-cardio="distance" value="${val(c.distance)}"/><i>${cardioUnit(c.kind)}</i></span>
        </label>
        <label class="cardio-field">
          <span class="cardio-lbl">Minuten</span>
          <span class="cardio-input"><input class="val-input" type="text" inputmode="numeric" autocomplete="off" data-cardio="minutes" value="${val(c.minutes)}"/><i>min</i></span>
        </label>
      </div>` : `<p class="wu-hint">Gerät antippen, um Cardio einzutragen.</p>`;
    // Mobility-Liste ist eingeklappt (sonst sehr lang); zu sehen sind dann nur
    // die gewählten Übungen. Antippen der Überschrift klappt alles aus.
    const mobList = allMobility();
    const picked = mobList.filter(m => wu.mobility.includes(m.id)).length;
    const items = mobList.filter(m => mobilityOpen || wu.mobility.includes(m.id)).map(m => {
      const on = wu.mobility.includes(m.id);
      return `<div class="warmup-item${on ? " done" : ""}" data-mob="${escapeHtml(m.id)}" role="button" aria-pressed="${on}">
        <span class="warmup-check${on ? " done" : ""}" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </span>
        <span class="warmup-text">${escapeHtml(m.label)}${m.dose ? ` <em>${escapeHtml(m.dose)}</em>` : ""}</span>
        ${m.custom ? `<button class="wu-del" data-del-mob="${escapeHtml(m.id)}" aria-label="${escapeHtml(m.label)} aus der Liste entfernen">×</button>` : ""}
      </div>`;
    }).join("");
    content.innerHTML = `
      <p class="wu-sec">Cardio <em>optional</em></p>
      ${cardioSeg}
      <div class="cardio-form">${cardioFields}</div>
      <button class="wu-sec wu-mob-toggle${mobilityOpen ? " open" : ""}" aria-expanded="${mobilityOpen}">
        <span>Mobility <em>${picked ? `${picked} gewählt` : "optional"}</em></span>
        <span class="wu-mob-more">${mobilityOpen ? "Einklappen" : `Alle ${mobList.length} zeigen`} ${ICONS.chevD}</span>
      </button>
      <div class="wu-list">${items}</div>
      ${mobilityOpen ? `<form class="wu-add" autocomplete="off">
        <input type="text" id="wu-add-input" maxlength="60" placeholder="Eigene Übung, z. B. Schulterkreisen" aria-label="Eigene Mobility-Übung" />
        <button type="submit" class="wu-add-btn" aria-label="Eigene Übung hinzufügen">${ICONS.plus}</button>
      </form>` : ""}`;

    content.querySelector(".wu-mob-toggle").addEventListener("click", () => {
      mobilityOpen = !mobilityOpen;
      renderWarmup();
    });

    // Cardio-Gerät: antippen wählt, erneut antippen hebt die Auswahl auf.
    content.querySelectorAll(".wu-cardio button").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.kind;
      if (wu.cardio && wu.cardio.kind === k) wu.cardio = null;
      else wu.cardio = { kind: k, distance: wu.cardio ? wu.cardio.distance : "", minutes: wu.cardio ? wu.cardio.minutes : "" };
      saveActiveSession();
      renderWarmup();
    }));
    // Distanz / Minuten — Komma als Dezimaltrenner erlaubt (z. B. 1,5 km).
    content.querySelectorAll("[data-cardio]").forEach(input => {
      const persist = (e) => {
        if (!wu.cardio) return;
        const raw = e.target.value.trim().replace(",", ".");
        const n = parseFloat(raw);
        wu.cardio[e.target.dataset.cardio] = raw === "" || !Number.isFinite(n) ? "" : n;
        updateWarmupLabel();
        saveActiveSession();
      };
      input.addEventListener("input", persist);
      input.addEventListener("change", persist);
    });
    // Mobility abhaken (ganze Zeile ist Tap-Ziel).
    content.querySelectorAll(".warmup-item[data-mob]").forEach(row => row.addEventListener("click", (e) => {
      if (e.target.closest(".wu-del")) return;
      const id = row.dataset.mob;
      wu.mobility = wu.mobility.includes(id) ? wu.mobility.filter(x => x !== id) : [...wu.mobility, id];
      row.classList.toggle("done");
      row.querySelector(".warmup-check").classList.toggle("done");
      row.setAttribute("aria-pressed", String(wu.mobility.includes(id)));
      updateWarmupLabel();
      saveActiveSession();
    }));
    // Eigene Übung entfernen (nur aus der Auswahlliste; Verlauf behält den Namen).
    content.querySelectorAll(".wu-del").forEach(btn => btn.addEventListener("click", async () => {
      const id = btn.dataset.delMob;
      const ok = await confirmSheet({ title: "Eigene Übung entfernen?", message: `„${mobilityLabel(id)}" verschwindet aus der Auswahl. Gespeicherte Trainings behalten den Eintrag.`, confirmLabel: "Entfernen", cancelLabel: "Behalten", danger: true });
      if (!ok) return;
      saveCustomMobility(loadCustomMobility().filter(x => x.id !== id));
      wu.mobility = wu.mobility.filter(x => x !== id);
      saveActiveSession();
      renderWarmup();
    }));
    // Eigene Übung hinzufügen → dauerhaft gespeichert und gleich abgehakt.
    const addForm = content.querySelector(".wu-add");
    if (addForm) addForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("#wu-add-input");
      const label = input.value.trim().replace(/\s+/g, " ").slice(0, 60);
      if (!label) return;
      const existing = allMobility().find(m => m.label.toLowerCase() === label.toLowerCase());
      const id = existing ? existing.id : "custom_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      if (!existing) saveCustomMobility([...loadCustomMobility(), { id, label }]);
      if (!wu.mobility.includes(id)) wu.mobility.push(id);
      saveActiveSession();
      renderWarmup();
    });
    updateWarmupLabel();
  }

  // Kurzfassung (z. B. „Crossover · 1,2 km · 8 min").
  function cardioShort(c) {
    if (!c) return "";
    const k = cardioKind(c.kind);
    const parts = [k ? k.label : c.kind];
    if (c.distance !== "" && c.distance != null) parts.push(`${numDe(c.distance)} ${cardioUnit(c.kind)}`);
    if (c.minutes !== "" && c.minutes != null) parts.push(`${numDe(c.minutes)} min`);
    return parts.join(" · ");
  }

  function updateWarmupLabel() {
    const wu = normalizeWarmup(state.workout.warmup);
    const parts = [];
    if (wu.cardio) parts.push(cardioShort(wu.cardio));
    if (wu.mobility.length) parts.push(`${wu.mobility.length} Mobility`);
    const any = parts.length > 0;
    $("#warmup-label").textContent = any ? "Warm-up erledigt" : "Warm-up";
    $("#warmup-meta").textContent = any ? parts.join(" + ") : "optional";
    $("#warmup-check").classList.toggle("on", any);
    $("#warmup-banner").classList.toggle("wu-complete", any);
  }

  // ─── Session-Marker (Periode / wenig Energie / krank) ─────
  // Optionaler Tag pro Einheit. Frisch pro Session, via saveActiveSession
  // gespiegelt, im Verlauf gespeichert. Ein aktiver Marker:
  //   1. senkt die Zielgewichte automatisch um 15 % (reversibel, idempotent),
  //   2. schützt den „zuletzt"-Referenzwert — eine markierte Einheit zieht die
  //      Vorbelegung NICHT nach unten (niedrigeres Gewicht ≠ Rückschritt).
  const FLAG_DEFS = [
    { key: "periode", label: "Periode" },
    { key: "wenigEnergie", label: "Wenig Energie" },
    { key: "krank", label: "Krank" }
  ];
  const ENERGY_REDUCTION = 0.85; // −15 %
  function defaultFlags() { return { periode: false, wenigEnergie: false, krank: false }; }
  function anyFlag(f) { return !!(f && (f.periode || f.wenigEnergie || f.krank)); }
  function activeFlagKeys(f) { return FLAG_DEFS.filter(d => f && f[d.key]).map(d => d.key); }
  function flagLabel(key) { const d = FLAG_DEFS.find(x => x.key === key); return d ? d.label : key; }
  function round05(n) { return Math.round(n * 2) / 2; }

  // Wendet den Energie-Abschlag auf alle noch OFFENEN, nicht manuell geänderten
  // Sätze an — immer aus dem unreduzierten Base-Wert gerechnet (idempotent &
  // reversibel). Faktor 1.0 = kein Marker → stellt die Normalwerte wieder her.
  // Richtungs-korrekt: invertierte Übung bekommt MEHR Gegengewicht, Zeit-Übung
  // weniger Sekunden, Körpergewicht/Wdh. bleiben unangetastet.
  function applyEnergyAdjustment() {
    if (!state.workout) return;
    const factor = anyFlag(state.workout.flags) ? ENERGY_REDUCTION : 1.0;
    for (const ex of state.workout.exercises) {
      const meta = EXERCISES[ex.id] || {};
      for (const s of ex.sets) {
        if (s.done || s.manual) continue;
        if (meta.metric === "duration") {
          if (s.durationBase !== "" && s.durationBase != null) {
            s.duration = factor === 1 ? s.durationBase : Math.max(1, Math.round(s.durationBase * factor));
          }
          continue;
        }
        // invertiert: weniger Leistung = MEHR Gegengewicht → Faktor spiegeln.
        const f = meta.inverseProgression ? (2 - factor) : factor;
        const adj = (base) => (base === "" || base == null) ? base : round05(base * f);
        s.weight  = adj(s.weightBase);
        s.weightL = adj(s.weightLBase);
        s.weightR = adj(s.weightRBase);
      }
    }
  }

  function renderFlags() {
    const host = $("#workout-flags");
    if (!host) return;
    const f = state.workout.flags || (state.workout.flags = defaultFlags());
    host.innerHTML = FLAG_DEFS.map(d =>
      `<button class="wk-flag${f[d.key] ? " on" : ""}" data-flag="${d.key}" aria-pressed="${f[d.key] ? "true" : "false"}">${escapeHtml(d.label)}</button>`
    ).join("");
    host.querySelectorAll(".wk-flag").forEach(btn => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.flag;
        f[key] = !f[key];
        applyEnergyAdjustment(); // greift sofort auf die offenen Sätze
        haptic(12);
        saveActiveSession();
        renderWorkout();
      });
    });
  }

  // Ein Schalter im Trainingskopf (statt pro Übung): toggelt `wenigEnergie`
  // für die ganze Einheit. Die Übungskarten zeigen nur noch den Hinweis.
  function renderEnergyToggle() {
    const btn = $("#wk-energy");
    if (!btn || !state.workout) return;
    const on = !!(state.workout.flags && state.workout.flags.wenigEnergie);
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.innerHTML = ICONS.energy;
  }
  function toggleEnergy() {
    if (!state.workout) return;
    const f = state.workout.flags || (state.workout.flags = defaultFlags());
    f.wenigEnergie = !f.wenigEnergie;
    applyEnergyAdjustment();
    haptic(12);
    saveActiveSession();
    renderWorkout();
  }

  // Bestes „letztes Mal" einer Übung (für den Overload-Hinweis).
  //   • Zeit-Übung  → längste zuletzt gehaltene Dauer  → { duration }
  //   • invertiert  → NIEDRIGSTES Gegengewicht (beste Leistung) → { w, r }
  //   • normal      → höchstes Gewicht + zugehörige Wdh.        → { w, r }
  function lastBest(ex) {
    const meta = EXERCISES[ex.id] || {};
    if (meta.metric === "duration") {
      let best = null;
      for (const s of ex.sets) {
        const d = num(s.lastDuration);
        if (Number.isFinite(d) && d > 0 && (!best || d > best.duration)) best = { duration: d };
      }
      return best;
    }
    const inverse = !!meta.inverseProgression;
    let best = null;
    const isBetter = (w) => !best ? true : (inverse ? w < best.w : w > best.w);
    for (const s of ex.sets) {
      const cands = [
        { w: s.lastWeight, r: s.lastReps },
        { w: s.lastWeightL, r: s.lastRepsL },
        { w: s.lastWeightR, r: s.lastRepsR }
      ];
      for (const c of cands) {
        const w = num(c.w), r = num(c.r);
        if (Number.isFinite(w) && w > 0 && isBetter(w)) best = { w, r: Number.isFinite(r) ? r : null };
      }
    }
    return best && best.w > 0 ? best : null;
  }

  // Formatiert das „Letztes Mal" je nach Mess-Modus.
  //   normal → „60 kg × 10"   invertiert → „25 kg Gegengewicht × 8"   Zeit → „45 s"
  function formatLastBest(ex, ob) {
    if (!ob) return null;
    const meta = EXERCISES[ex.id] || {};
    if (meta.metric === "duration") return `${numDe(ob.duration)} s`;
    const suffix = meta.inverseProgression ? " Gegengewicht" : "";
    return `${numDe(ob.w)} kg${suffix}${ob.r != null ? ` × ${numDe(ob.r)}` : ""}`;
  }

  // Beschriftung über dem aktiven Satz, wo das Standard-„kg × Wdh." nicht passt.
  function setCaption(ex) {
    const meta = EXERCISES[ex.id] || {};
    if (meta.metric === "duration") return "Haltedauer (Sek.)";
    if (meta.inverseProgression) return "Gegengewicht (kg)";
    if (meta.repsPerDirection) return "Wdh. pro Richtung";
    return "";
  }

  // ─── Set-Rendering (Stepper-Logging) ─────────────────
  // Ein Stepper: [−] [Eingabefeld] [+]. Hybrid — ± verstellt, Antippen tippt.
  function stepperHTML(field, value, unit, exIdx, sIdx, delta) {
    const isWeight = field.startsWith("weight");
    const v = (value === "" || value == null) ? "" : value;
    return `<span class="stepper">
      <button class="step" data-ex="${exIdx}" data-set="${sIdx}" data-field="${field}" data-delta="${-delta}" aria-label="weniger">${ICONS.minus}</button>
      <span class="val"><input class="val-input" type="text" inputmode="${isWeight ? "decimal" : "numeric"}" autocomplete="off"
            value="${v}" data-field="${field}" data-ex="${exIdx}" data-set="${sIdx}"/><i>${unit}</i></span>
      <button class="step" data-ex="${exIdx}" data-set="${sIdx}" data-field="${field}" data-delta="${delta}" aria-label="mehr">${ICONS.plus}</button>
    </span>`;
  }

  // Kompakte Lese-Darstellung eines Satzes (done/next).
  function setReadHTML(ex, set) {
    if (ex.metric === "duration") {
      const d = (set.duration === "" || set.duration == null) ? "–" : set.duration;
      return `<span class="set-read">${d} s</span>`;
    }
    if (ex.split) {
      const side = (w, r) => `${w ?? "–"}×${r ?? "–"}`;
      return `<span class="set-read">L ${side(set.weightL, set.repsL)}<i> · </i>R ${side(set.weightR, set.repsR)}</span>`;
    }
    return `<span class="set-read">${set.weight === "" || set.weight == null ? "–" : set.weight} kg<i>×</i>${set.reps === "" || set.reps == null ? "–" : set.reps}</span>`;
  }

  function setRowHTML(ex, set, exIdx, sIdx, activeIdx) {
    const stateCls = set.done ? "done" : (sIdx === activeIdx ? "active" : "next");
    if (stateCls !== "active") {
      // Erledigter Satz: antippbar zum Zurücknehmen → dezentes Undo-Glyph als
      // Affordance (sonst ist nicht erkennbar, dass man rückgängig machen kann).
      if (set.done) {
        return `<div class="set done" data-undo="${exIdx}-${sIdx}" data-set="${sIdx}" role="button" aria-label="Satz ${sIdx + 1} rückgängig machen">
          <span class="set-n">${sIdx + 1}</span>
          ${setReadHTML(ex, set)}
          <span class="set-undo" aria-hidden="true">${ICONS.undo}</span>
          <span class="set-mark ok">${ICONS.check}</span>
        </div>`;
      }
      return `<div class="set next" data-set="${sIdx}">
        <span class="set-n">${sIdx + 1}</span>
        ${setReadHTML(ex, set)}
        <span class="set-mark"></span>
      </div>`;
    }
    // Aktiver Satz → Stepper-Felder oben, Bestätigen als vollbreiter Button
    // darunter. So läuft nichts über den Kartenrand und das Tap-Ziel ist groß.
    const go = `<button class="set-go" data-go="${exIdx}-${sIdx}" aria-label="Satz ${sIdx + 1} bestätigen">${ICONS.check}<span>Satz fertig</span></button>`;
    const cap = setCaption(ex);
    const capHTML = cap ? `<span class="set-cap">${cap}</span>` : "";
    // Zeit-Übung: ein einzelner Sekunden-Stepper (kein Gewicht, keine Wdh.).
    if (ex.metric === "duration") {
      return `<div class="set active" data-set="${sIdx}">
        ${capHTML}
        <div class="set-fields">
          <span class="set-n">${sIdx + 1}</span>
          ${stepperHTML("duration", set.duration, "s", exIdx, sIdx, 5)}
        </div>
        ${go}
      </div>`;
    }
    if (ex.split) {
      return `<div class="set active split" data-set="${sIdx}">
        <div class="set-fields">
          <span class="set-n">${sIdx + 1}</span>
          <div class="set-sides">
            <div class="side"><span class="side-l">L</span>${stepperHTML("weightL", set.weightL, "kg", exIdx, sIdx, 2.5)}${stepperHTML("repsL", set.repsL, "Wdh", exIdx, sIdx, 1)}</div>
            <div class="side"><span class="side-l">R</span>${stepperHTML("weightR", set.weightR, "kg", exIdx, sIdx, 2.5)}${stepperHTML("repsR", set.repsR, "Wdh", exIdx, sIdx, 1)}</div>
          </div>
        </div>
        ${go}
      </div>`;
    }
    return `<div class="set active" data-set="${sIdx}">
      ${capHTML}
      <div class="set-fields">
        <span class="set-n">${sIdx + 1}</span>
        ${stepperHTML("weight", set.weight, "kg", exIdx, sIdx, 2.5)}
        ${stepperHTML("reps", set.reps, "Wdh", exIdx, sIdx, 1)}
      </div>
      ${go}
    </div>`;
  }

  // L/R-Umschalter (Segmented Control) für einseitige Übungen.
  function segHTML(ex, exIdx) {
    return `<div class="seg" data-seg-ex="${exIdx}">
      <button class="${ex.split ? "" : "on"}" data-split="0">Beidseitig</button>
      <button class="${ex.split ? "on" : ""}" data-split="1">Einseitig L / R</button>
    </div>`;
  }

  // Notiz im Training — eingeklappt (Vorschau) oder ausgeklappt (Textarea).
  function noteHTML(ex) {
    const note = getUserNote(ex.id);
    // Vollbild-Layout: genug Platz → Notiz ist immer direkt editierbar
    // ausgeklappt (kein Peek/Toggle mehr).
    return `<div class="note-edit">
      <span class="ovl note-ovl">${ICONS.info} Deine Notiz</span>
      <textarea class="note-input" rows="3" data-note-ex="${ex.id}" placeholder="Griff, Sitzposition, Gefühl …">${escapeHtml(note)}</textarea>
    </div>`;
  }

  // ─── Workout-Ansicht rendern ─────────────────────────
  function renderWorkout() {
    const day = PLAN[state.currentDay];
    $("#workout-title").textContent = day.title;
    $("#workout-sub").textContent = dotted(day.subtitle);
    updateProgress();
    renderWarmup();
    renderFlags();
    renderEnergyToggle();

    const list = $("#exercise-list");
    list.innerHTML = "";
    state.workout.exercises.forEach((ex, exIdx) => {
      // Impro: leerer Region-Slot → Auswahl-Karte statt Übungskarte.
      if (ex.placeholder) {
        const slotCard = document.createElement("div");
        slotCard.className = "ex-card impro-slot deck-screen";
        slotCard.dataset.label = ex.region || "Übung wählen";
        slotCard.dataset.done = "false";
        slotCard.innerHTML = `
          <button class="impro-choose" data-slot="${exIdx}" aria-label="${escapeHtml(ex.region)}: Übung wählen">
            <span class="impro-slot-region">${escapeHtml(ex.region)}</span>
            <span class="impro-slot-hint">${ICONS.plus} Übung wählen</span>
          </button>`;
        slotCard.querySelector(".impro-choose").addEventListener("click", () => chooseImproExercise(exIdx));
        list.appendChild(slotCard);
        return;
      }

      const meta = EXERCISES[ex.id];
      const activeIdx = ex.sets.findIndex(s => !s.done);
      const ob = lastBest(ex);
      const allDone = ex.sets.length > 0 && ex.sets.every(s => s.done);
      // Dezente Vorschau: was kommt nach dieser Übung? Nächste Übung (bzw.
      // Region bei leerem Impro-Slot) oder der Abschluss-Screen.
      const nextEx = state.workout.exercises[exIdx + 1];
      const nextLabel = nextEx
        ? (nextEx.placeholder ? nextEx.region : (EXERCISES[nextEx.id]?.name || nextEx.region || "Nächste Übung"))
        : "Training beenden";
      const card = document.createElement("div");
      card.className = "ex-card deck-screen";
      card.dataset.exId = ex.id;
      card.dataset.label = meta.name;
      card.dataset.done = allDone ? "true" : "false";

      // Dritter Zustand „übersprungen": eigener, neutraler Look (nicht rot,
      // nicht ausgeblendet, nicht wie „nicht geschafft"). Reversibel über
      // „Aufnehmen". Zählt nicht in den Fortschritt (siehe updateProgress).
      if (ex.skipped) {
        card.className = "ex-card skipped deck-screen";
        card.dataset.done = "false";
        card.innerHTML = `
          <div class="ex-head">
            <span class="ex-figure" aria-hidden="true">${meta.svg}</span>
            <div class="ex-skip-main">
              <h3>${escapeHtml(meta.name)}</h3>
              <span class="skip-pill">${ICONS.skip} Heute ausgelassen</span>
            </div>
            <button class="ex-resume" data-resume="${exIdx}" aria-label="${escapeHtml(meta.name)} wieder aufnehmen">${ICONS.undo}<span>Aufnehmen</span></button>
          </div>`;
        card.querySelector("[data-resume]").addEventListener("click", () => {
          const i = +card.querySelector("[data-resume]").dataset.resume;
          state.workout.exercises[i].skipped = false;
          state.workout.exercises[i].expanded = true;
          haptic(15);
          renderWorkout();
        });
        list.appendChild(card);
        return;
      }

      card.innerHTML = `
        <button class="ex-head" data-detail="${exIdx}" aria-label="${escapeHtml(meta.name)} – Details">
          <span class="ex-figure">${meta.svg}</span>
          <span class="ex-meta">
            <h3>${escapeHtml(meta.name)}${ex.addedInSession ? `<span class="ex-added">Zusatz heute</span>` : ""}</h3>
            <p>${escapeHtml(meta.target)} · ${ex.metric === "duration" ? `${ex.sets.length} × Halten` : `${ex.sets.length} × ${ex.repsLow}–${ex.repsHigh}${meta.repsPerDirection ? " / Richtung" : ""}`}</p>
          </span>
          ${allDone ? `<span class="ex-done-badge">${ICONS.check} fertig</span>` : ""}
        </button>
        <div class="ex-body">
          ${ex.unilateral ? segHTML(ex, exIdx) : ""}
          ${ob ? `<div class="oh-hint">${ICONS.trend} Letztes Mal <b>${escapeHtml(formatLastBest(ex, ob))}</b></div>` : ""}
          ${anyFlag(state.workout.flags) ? `<div class="oh-hint energy-hint">${ICONS.energy} Heute −15 % · ${escapeHtml(activeFlagKeys(state.workout.flags).map(flagLabel).join(", "))}</div>` : ""}
          <div class="set-stack">
            ${ex.sets.map((set, sIdx) => setRowHTML(ex, set, exIdx, sIdx, activeIdx)).join("")}
          </div>
          ${noteHTML(ex)}
          <div class="ex-actions">
            ${ex.slotKey
              ? `<button class="ex-swap" data-impro-swap="${exIdx}">${ICONS.swap} Wechseln</button>`
              : ((meta.alternatives && meta.alternatives.length) ? `<button class="ex-swap" data-swap-ex="${exIdx}">${ICONS.swap} Tauschen</button>` : "")}
            <button class="ex-skip" data-skip-ex="${exIdx}">${ICONS.skip} Heute auslassen</button>
            <button class="ex-remove" data-remove-ex="${exIdx}">${ICONS.trash} Entfernen</button>
          </div>
          <button class="ex-next" data-next-from="${exIdx}">
            <span class="ex-next-ovl">Als Nächstes</span>
            <span class="ex-next-name">${escapeHtml(nextLabel)}</span>
            ${ICONS.chevR}
          </button>
        </div>`;

      // Kopf antippen → Übungsdetail (Animation, Tags, Tauschen)
      const headBtn = card.querySelector(".ex-head[data-detail]");
      if (headBtn) headBtn.addEventListener("click", () => openExerciseDetail(+headBtn.dataset.detail));

      // Stepper ± — verstellt den Wert des aktiven Satzes
      card.querySelectorAll(".step").forEach(btn => {
        btn.addEventListener("click", () => {
          const exI = +btn.dataset.ex, sI = +btn.dataset.set, field = btn.dataset.field, d = parseFloat(btn.dataset.delta);
          const set = state.workout.exercises[exI].sets[sI];
          const cur = num(set[field]);
          set[field] = Math.max(0, +(((Number.isFinite(cur) ? cur : 0) + d).toFixed(1)));
          // Gewicht/Dauer von Hand verstellt → vom Energie-Abschlag ausnehmen.
          if (field.startsWith("weight") || field === "duration") set.manual = true;
          touchWorkout();
          const inp = card.querySelector(`.val-input[data-ex="${exI}"][data-set="${sI}"][data-field="${field}"]`);
          if (inp) inp.value = set[field];
          updateLiveTonnage();
          saveActiveSession();
        });
      });

      // Direkte Tastatureingabe im Stepper-Feld (Hybrid)
      card.querySelectorAll(".val-input").forEach(input => {
        const persist = (e) => {
          const exI = +e.target.dataset.ex, sI = +e.target.dataset.set, field = e.target.dataset.field;
          const set = state.workout.exercises[exI].sets[sI];
          const raw = e.target.value.trim().replace(",", ".");
          set[field] = raw === "" ? "" : parseFloat(raw);
          if (field.startsWith("weight") || field === "duration") set.manual = true;
          touchWorkout();
          updateLiveTonnage();
          saveActiveSession();
        };
        input.addEventListener("input", persist);
        input.addEventListener("change", persist);
      });

      // Notiz bearbeiten (immer ausgeklappt → kein Toggle mehr)
      const noteInput = card.querySelector(".note-input");
      if (noteInput) {
        const persistNote = (e) => setUserNote(e.target.dataset.noteEx, e.target.value);
        // Höhe wächst mit dem Text, damit lange Notizen nicht abgeschnitten sind.
        const fit = () => {
          if (!noteInput.isConnected || !noteInput.offsetParent) return; // unsichtbar → rows=3 bleibt
          noteInput.style.height = "auto"; noteInput.style.height = noteInput.scrollHeight + "px";
        };
        requestAnimationFrame(fit);
        noteInput.addEventListener("input", fit);
        noteInput.addEventListener("input", persistNote);
        noteInput.addEventListener("change", persistNote);
      }

      // L/R-Umschalter (Segmented Control)
      card.querySelectorAll(".seg button").forEach(b => {
        b.addEventListener("click", () => {
          state.workout.exercises[exIdx].split = b.dataset.split === "1";
          renderWorkout();
        });
      });

      // Übung gegen Alternative tauschen (bzw. bei Impro: Region neu wählen).
      const swapBtn = card.querySelector(".ex-swap");
      if (swapBtn) swapBtn.addEventListener("click", () => {
        if (swapBtn.dataset.improSwap != null) chooseImproExercise(+swapBtn.dataset.improSwap);
        else openSwap(+swapBtn.dataset.swapEx);
      });

      // Übung heute auslassen (session-only, reversibel) → „übersprungen"-Screen.
      const skipBtn = card.querySelector(".ex-skip");
      if (skipBtn) skipBtn.addEventListener("click", () => {
        const i = +skipBtn.dataset.skipEx;
        state.workout.exercises[i].skipped = true;
        haptic(15);
        saveActiveSession();
        renderWorkout();
      });

      // Übung ganz aus dieser Einheit entfernen.
      const removeBtn = card.querySelector(".ex-remove");
      if (removeBtn) removeBtn.addEventListener("click", () => removeExerciseFromSession(+removeBtn.dataset.removeEx));

      // „Als Nächstes"-Vorschau antippen → zum nächsten Deck-Screen wischen.
      const nextBtn = card.querySelector(".ex-next");
      if (nextBtn) nextBtn.addEventListener("click", () => {
        const deck = $("#workout-deck");
        if (!deck) return;
        const screens = [...deck.querySelectorAll(".deck-screen")];
        const idx = screens.indexOf(card);
        if (idx >= 0 && screens[idx + 1]) {
          screens[idx + 1].scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
        }
      });

      // Satz bestätigen → done, Pause starten
      card.querySelectorAll(".set-go").forEach(btn => {
        let busy = false;
        btn.addEventListener("click", () => {
          if (busy) return; busy = true; setTimeout(() => { busy = false; }, 350);
          const [exI, sI] = btn.dataset.go.split("-").map(Number);
          const exObj = state.workout.exercises[exI];
          const set = exObj.sets[sI];
          set.done = true;
          touchWorkout();
          haptic(15); // kurzer Tick beim Abhaken
          // „Zuletzt"-Wert merken — metric-/invers-bewusst (Zeit: längste,
          // invertiert: niedrigstes Gegengewicht, normal: schwerstes).
          // An markierten Einheiten NICHT aktualisieren: ein schwacher Tag soll
          // die Vorbelegung nicht nach unten ziehen (Periode/Energie/krank).
          const rep = repValueForStore(exObj);
          if (rep != null && !anyFlag(state.workout.flags)) {
            const lw = loadLastWeights(); lw[exObj.id] = rep; saveLastWeights(lw);
          }
          startTimer(exObj.rest);
          renderWorkout();
        });
      });

      // Erledigten Satz wieder öffnen (Antippen)
      card.querySelectorAll(".set[data-undo]").forEach(row => {
        row.addEventListener("click", () => {
          const [exI, sI] = row.dataset.undo.split("-").map(Number);
          state.workout.exercises[exI].sets[sI].done = false;
          touchWorkout();
          stopTimer();
          renderWorkout();
        });
      });

      list.appendChild(card);
    });

    // Warm-up-Checkliste bleibt im Vollbild-Screen aufgeklappt sichtbar.
    $("#warmup-banner").classList.add("open");

    // Fortschrittspunkte neu aufbauen, nachdem alle Screens im DOM sind.
    renderDots();

    // Jede Render-auslösende Mutation (abhaken, undo, split, tauschen …) hier
    // mitsichern. Handler ohne Re-Render (Stepper ±, Eingabe, Warm-up) speichern
    // zusätzlich selbst.
    saveActiveSession();
  }

  function updateProgress() {
    updateLiveTonnage();
  }

  // Fortschrittspunkte: ein Punkt pro Deck-Screen (Warm-up, jede Übung,
  // Abschluss) in Dokumentreihenfolge. Antippen springt direkt hin.
  // Erledigte Übungen (alle Sätze done) bekommen einen gefüllten Punkt.
  function renderDots() {
    const dotsHost = $("#workout-dots");
    const deck = $("#workout-deck");
    if (!dotsHost || !deck) return;
    const screens = [...deck.querySelectorAll(".deck-screen")];
    dotsHost.innerHTML = screens.map((scr, i) =>
      `<button class="wk-dot${scr.dataset.done === "true" ? " done" : ""}" data-dot="${i}" role="tab" aria-label="${escapeHtml(scr.dataset.label || "Screen " + (i + 1))}"></button>`
    ).join("");
    dotsHost.querySelectorAll(".wk-dot").forEach((d, i) => {
      d.addEventListener("click", () => {
        screens[i].scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
      });
    });

    // Zähler „X von Y Übungen": nur echte Übungs-Screens (ohne Warm-up/Abschluss),
    // erledigt = alle Sätze abgehakt (data-done).
    const countEl = $("#workout-count");
    if (countEl) {
      // Übersprungene Übungen zählen NICHT mit — eine ausgelassene Übung darf
      // die Einheit nicht unvollständig aussehen lassen.
      const exScreens = screens.filter(s => s.classList.contains("ex-card") && !s.classList.contains("skipped"));
      const doneEx = exScreens.filter(s => s.dataset.done === "true").length;
      countEl.innerHTML = exScreens.length
        ? `<b>${doneEx}</b> von ${exScreens.length} Übungen`
        : "";
    }
    updateActiveDot();
  }

  // Aktiven Punkt aus der horizontalen Scroll-Position ableiten (jeder Screen
  // ist 100 % breit). Funktioniert für Touch-Momentum wie für Maus/Trackpad.
  function updateActiveDot() {
    const deck = $("#workout-deck");
    const dotsHost = $("#workout-dots");
    if (!deck || !dotsHost) return;
    const w = deck.clientWidth || 1;
    const idx = Math.round(deck.scrollLeft / w);
    dotsHost.querySelectorAll(".wk-dot").forEach((d, i) => d.classList.toggle("active", i === idx));
  }

  // Live mitlaufende Tonnage der laufenden Session (noch nicht gespeicherter State).
  function currentWorkoutTonnage() {
    return state.workout ? tonnageOf(state.workout.exercises) : 0;
  }
  function updateLiveTonnage() {
    const el = $("#workout-tonnage");
    if (!el) return;
    const t = currentWorkoutTonnage();
    const skipped = state.workout ? state.workout.exercises.filter(e => e.skipped).length : 0;
    const parts = [];
    if (t > 0) parts.push(`${formatKg(t)} kg bewegt`);
    // Übersprungenes explizit ausweisen („… · 1 übersprungen") statt es als
    // fehlende Übung zu kaschieren.
    if (skipped > 0) parts.push(`${skipped} übersprungen`);
    el.textContent = parts.join(" · ");
  }

  // ─── Timer (Wall-Clock-basiert) ──────────────────────
  // Zähle nicht mit setInterval-Dekrement, sondern berechne aus end-Timestamp.
  // Das hält die Anzeige korrekt, wenn der Tab im Hintergrund war oder der
  // Browser den Interval drosselt.
  function startTimer(seconds) {
    stopTimer();
    const now = Date.now();
    state.timer = {
      endAt: now + seconds * 1000,
      total: seconds,
      tickId: null,
      finished: false
    };
    showTimerOverlay();
    updateTimerDisplay();
    state.timer.tickId = setInterval(tickTimer, 250);
  }

  function tickTimer() {
    if (!state.timer) return;
    const remainingMs = state.timer.endAt - Date.now();
    if (remainingMs <= 0 && !state.timer.finished) {
      state.timer.finished = true;
      finishTimer();
      return;
    }
    updateTimerDisplay();
  }

  function stopTimer() {
    if (state.timer?.tickId) clearInterval(state.timer.tickId);
    state.timer = null;
    hideTimerOverlay();
  }

  // Haptik als progressive enhancement: respektiert die Vibrations-Einstellung,
  // existiert nur auf Geräten mit navigator.vibrate (z. B. Android-Chrome;
  // iOS Safari kennt es nicht → still ohne Effekt).
  function haptic(pattern) {
    if (state.settings.vibration && navigator.vibrate) {
      try { navigator.vibrate(pattern); } catch {}
    }
  }

  function finishTimer() {
    if (state.timer?.tickId) clearInterval(state.timer.tickId);
    if (state.settings.sound) playBeep();
    haptic([200, 100, 200]);
    setTimeout(() => {
      hideTimerOverlay();
      state.timer = null;
    }, 500);
  }

  function updateTimerDisplay() {
    if (!state.timer) return;
    const remainingMs = state.timer.endAt - Date.now();
    const s = Math.max(0, Math.ceil(remainingMs / 1000));
    const min = Math.floor(s / 60);
    const sec = s % 60;
    $("#timer-display").textContent =
      `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }

  // iOS friert JS ein, wenn die App im Hintergrund ist — setInterval pausiert,
  // Audio/Vibration feuern nicht. Bei Rückkehr holen wir das nach: ist die
  // Pause abgelaufen, sofort beep + vibrate, sonst Anzeige sync'n.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (!state.timer || state.timer.finished) return;
    if (state.timer.endAt - Date.now() <= 0) {
      state.timer.finished = true;
      finishTimer();
    } else {
      updateTimerDisplay();
    }
  });

  function showTimerOverlay() { $("#timer-overlay").classList.remove("hidden"); }
  function hideTimerOverlay() { $("#timer-overlay").classList.add("hidden"); }

  // ─── Web Audio Beep ──────────────────────────────────
  // iOS verlangt User-Gesture für ersten AudioContext.
  // Wir initialisieren beim ersten Tap und resumen, falls suspended.
  let audioCtx = null;
  function ensureAudio() {
    if (!audioCtx) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = new Ctx();
      } catch { return; }
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }
  // Beim ersten Click/Touch initialisieren (einmalig).
  const audioInit = () => {
    ensureAudio();
    window.removeEventListener("pointerdown", audioInit);
    window.removeEventListener("touchstart", audioInit);
  };
  window.addEventListener("pointerdown", audioInit, { once: false });
  window.addEventListener("touchstart", audioInit, { once: false });

  function playBeep() {
    ensureAudio();
    if (!audioCtx) return;
    try {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.frequency.value = 880;
      osc.type = "sine";
      const t = audioCtx.currentTime;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.3, t + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
      osc.start(t);
      osc.stop(t + 0.6);
    } catch {
      // Audio nicht verfügbar, leise scheitern
    }
  }

  // Persistiert einen Satz schlank: im Split-Modus die L/R-Werte, sonst den
  // gemeinsamen Wert. `unilateral`/`split` werden mitgespeichert, damit die
  // Tonnage später aus den GELOGGTEN Daten rechnet (nicht aus aktueller Meta).
  function serializeSet(s, ex) {
    const n = (v) => (v === "" || v == null ? null : v);
    const out = { done: s.done };
    // Zeit-Übung: nur die Haltedauer; Flag mitschreiben (Tonnage/Anzeige).
    if (ex.metric === "duration") {
      out.metric = "duration";
      out.duration = n(s.duration);
      return out;
    }
    if (ex.split) {
      out.split = true;
      out.weightL = n(s.weightL);
      out.repsL = n(s.repsL);
      out.weightR = n(s.weightR);
      out.repsR = n(s.repsR);
    } else {
      out.weight = n(s.weight);
      out.reps = n(s.reps);
    }
    if (ex.unilateral) out.unilateral = true;
    // Invertiert (Gegengewicht) mitschreiben, damit die Tonnage später 0 ist.
    if (ex.inverseProgression) out.inverse = true;
    return out;
  }

  // Warm-up für den Verlauf: Cardio (leere Werte → null) und die Mobility-
  // Übungen MIT Namen, damit der Verlauf lesbar bleibt, auch wenn eine eigene
  // Übung später aus der Auswahl entfernt wird.
  function serializeWarmup(wu) {
    const w = normalizeWarmup(wu);
    const numOrNull = (v) => {
      const n = Number(v);
      return (v === "" || v == null || !Number.isFinite(n)) ? null : n;
    };
    return {
      v: 2,
      cardio: w.cardio ? { kind: w.cardio.kind, distance: numOrNull(w.cardio.distance), minutes: numOrNull(w.cardio.minutes) } : null,
      mobility: w.mobility.map(id => ({ id, label: mobilityLabel(id) || id }))
    };
  }

  // ─── Workout beenden ─────────────────────────────────
  // `ymd` = Kalendertag (YYYY-MM-DD), dem das Training zugeordnet wird. Wird es
  // am selben Tag beendet, zählt der echte Zeitpunkt; sonst der Startzeitpunkt
  // (falls an dem Tag) bzw. Mittag des gewählten Tages — nie „heute" per Zufall.
  function finishWorkout(ymd, { goHome = true } = {}) {
    const w = state.workout;
    const now = new Date();
    const started = new Date(w.startedAt || now.getTime());
    const day = ymd || workoutActivityDay(w);
    let date;
    if (day === ymdKey(now)) date = now;
    else if (day === ymdKey(started)) date = started;
    else { const [y, m, d] = day.split("-").map(Number); date = new Date(y, m - 1, d, 12, 0, 0, 0); }

    const history = loadHistory();
    // Unbefüllte Impro-Slots (Platzhalter) fließen nicht in den Verlauf ein.
    const realExercises = w.exercises.filter(ex => ex && !ex.placeholder && ex.id);
    const session = {
      id: newSessionId(),
      day: w.day,
      date: uniqueISO(date, history),
      startedAt: started.toISOString(),
      finishedAt: now.toISOString(),
      warmup: serializeWarmup(w.warmup),
      flags: activeFlagKeys(w.flags), // [] wenn nichts markiert
      exercises: realExercises.map(ex => ({
        id: ex.id,
        sets: ex.sets.map(s => serializeSet(s, ex))
      }))
    };
    history.push(session);
    saveHistorySorted(history); // chronologisch einsortieren (auch nachträglich)
    // Carry-Forward aus dem Verlauf neu ableiten: markierte Tage zählen nicht,
    // pro Übung gewinnt der jüngste Wert — korrekt auch bei rückdatierten Einheiten.
    rebuildLastWeights();

    const tonnage = sessionTonnage(session);
    state.workout = null;
    state.currentDay = null;
    clearActiveSession(); // Einheit abgeschlossen → aktive Session aufräumen

    showSessionSummary(tonnage, day, goHome);
  }

  // Laufendes Training verwerfen (nichts in den Verlauf). Die während des
  // Trainings live gemerkten Gewichte werden auf den Verlaufsstand zurückgesetzt.
  function discardWorkout() {
    stopTimer();
    state.workout = null;
    state.currentDay = null;
    clearActiveSession();
    rebuildLastWeights();
  }

  // Eindeutiger ISO-Zeitstempel: bei Kollision sekundenweise weiterschieben.
  function uniqueISO(date, history, excludeId) {
    const taken = new Set(history.filter(s => s.id !== excludeId).map(s => s.date));
    const d = new Date(date.getTime());
    let iso = d.toISOString();
    while (taken.has(iso)) { d.setSeconds(d.getSeconds() + 1); iso = d.toISOString(); }
    return iso;
  }

  // ─── Beenden-Dialog ──────────────────────────────────
  // Ein Sheet für alle Wege zum Beenden: Kopf-Button, Abschluss-Screen,
  // Home-Karte, neues Training starten und das Liegengeblieben-Prompt beim
  // Öffnen. Datum ist vorausgefüllt mit dem Tag der letzten Aktivität.
  // Ergebnis: "saved" | "discarded" | "continue" | null (geschlossen).
  let finishPromptOpen = false;
  function promptFinish({ reason = "finish" } = {}) {
    const w = state.workout;
    if (!w || finishPromptOpen) return Promise.resolve(null);
    finishPromptOpen = true;
    stopTimer();
    return new Promise((resolve) => {
      const sheet = $("#finish-sheet");
      const dateInput = $("#finish-date");
      const saveBtn = $("#finish-save");
      const contBtn = $("#finish-continue");
      const discardBtn = $("#finish-discard");
      const stale = isStaleWorkout(w);
      const activityDay = workoutActivityDay(w);
      const title = PLAN[w.day] ? PLAN[w.day].title : w.day;
      const setsDone = w.exercises.reduce((n, ex) => n + (ex.sets || []).filter(s => s.done).length, 0);

      $("#finish-title").textContent = stale
        ? `Offenes Training vom ${formatDayLabel(activityDay)}`
        : (reason === "start" ? "Es läuft noch ein Training" : "Training beenden");
      const parts = [`${title} · ${setsDone} ${setsDone === 1 ? "Satz" : "Sätze"} abgehakt.`];
      if (stale) parts.push("Es wurde nicht beendet. Speichere es für den Tag, an dem du trainiert hast.");
      else if (reason === "start") parts.push("Erst abschließen, dann startet das neue Training.");
      if (!setsDone) parts.push("Noch kein Satz abgehakt — Verwerfen ist vermutlich richtig.");
      $("#finish-message").textContent = parts.join(" ");

      dateInput.value = activityDay;
      dateInput.max = ymdKey(new Date());
      const updateLabel = () => {
        const v = dateInput.value || activityDay;
        saveBtn.textContent = `Speichern für ${shortDayLabel(v)}`;
      };
      updateLabel();
      contBtn.textContent = reason === "start" ? "Zurück zum Training" : "Weiter trainieren";

      openSheet(sheet);

      let done = false;
      // Sheet abbauen (Listener weg, ausblenden) — ohne schon aufzulösen.
      function teardown() {
        if (done) return false; done = true;
        finishPromptOpen = false;
        closeSheet(sheet);
        dateInput.removeEventListener("input", updateLabel);
        dateInput.removeEventListener("change", updateLabel);
        saveBtn.removeEventListener("click", onSave);
        contBtn.removeEventListener("click", onContinue);
        discardBtn.removeEventListener("click", onDiscard);
        sheet.removeEventListener("click", onBackdrop);
        return true;
      }
      function close(result) { if (teardown()) resolve(result); }
      const onSave = () => {
        const ymd = dateInput.value || activityDay;
        close("saved");
        // Beim Start eines neuen Trainings nicht nach Home springen.
        finishWorkout(ymd, { goHome: reason !== "start" });
      };
      const onContinue = () => {
        close("continue");
        resumeWorkout();
      };
      // Verwerfen braucht eine zweite Bestätigung; erst danach auflösen.
      const onDiscard = async () => {
        if (!teardown()) return;
        const ok = await confirmSheet({
          title: "Training verwerfen?",
          message: "Die abgehakten Sätze dieser Einheit werden nicht gespeichert.",
          confirmLabel: "Verwerfen",
          cancelLabel: "Behalten",
          danger: true
        });
        if (!ok) { resolve(await promptFinish({ reason })); return; }
        discardWorkout();
        if (reason !== "start") { renderHome(); showView("home"); }
        resolve("discarded");
      };
      const onBackdrop = (e) => { if (e.target === sheet) close(null); };
      dateInput.addEventListener("input", updateLabel);
      dateInput.addEventListener("change", updateLabel);
      saveBtn.addEventListener("click", onSave);
      contBtn.addEventListener("click", onContinue);
      discardBtn.addEventListener("click", onDiscard);
      sheet.addEventListener("click", onBackdrop);
    });
  }

  // ─── Session-Summary mit Tonnage-Zähler ──────────────
  function showSessionSummary(tonnage, ymd, goHome = true) {
    const overlay = $("#session-summary");
    const valueEl = $("#session-summary-value");
    // Titel nennt den Tag, dem das Training zugeordnet wurde.
    const label = ymd ? shortDayLabel(ymd) : "heute";
    $("#session-summary-title").textContent =
      label === "heute" ? "Heute bewegt" : (label === "gestern" ? "Gestern bewegt" : `Bewegt am ${label}`);
    overlay.classList.remove("hidden");

    if (tonnage <= 0) {
      valueEl.textContent = "0";
    } else {
      // Zahlen-Hochzählen über ~1.2s
      const start = performance.now();
      const dur = 1200;
      function tick(now) {
        const t = Math.min(1, (now - start) / dur);
        const eased = 1 - Math.pow(1 - t, 3);
        const v = Math.round(tonnage * eased);
        valueEl.textContent = v.toLocaleString("de-DE");
        if (t < 1) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }

    // Einmalig schließen — per Timeout ODER Antippen (was zuerst kommt).
    let closed = false;
    const dismiss = () => {
      if (closed) return; closed = true;
      clearTimeout(timer);
      overlay.removeEventListener("click", dismiss);
      overlay.classList.add("hidden");
      if (goHome) { renderHome(); showView("home"); }
    };
    const timer = setTimeout(dismiss, 2400);
    overlay.addEventListener("click", dismiss);
  }

  // ─── Bottom Sheets / Dialoge ─────────────────────────
  // Gemeinsames Auf-/Zuklapp-Verhalten (Klasse + 220ms-Abblende) für alle Sheets.
  function openSheet(el) {
    el.classList.remove("hidden");
    requestAnimationFrame(() => el.classList.add("visible"));
  }
  function closeSheet(el) {
    el.classList.remove("visible");
    setTimeout(() => el.classList.add("hidden"), 220);
  }

  function confirmSheet({ title, message, confirmLabel = "OK", cancelLabel = "Abbrechen", danger = false }) {
    return new Promise((resolve) => {
      const sheet = $("#sheet");
      const titleEl = $("#sheet-title");
      const msgEl = $("#sheet-message");
      const okBtn = $("#sheet-confirm");
      const cancelBtn = $("#sheet-cancel");

      titleEl.textContent = title || "";
      titleEl.style.display = title ? "" : "none";
      msgEl.textContent = message || "";
      okBtn.textContent = confirmLabel;
      cancelBtn.textContent = cancelLabel;
      // Info-Sheets ohne Abbrechen-Label: leeren Button ausblenden.
      cancelBtn.style.display = cancelLabel ? "" : "none";
      okBtn.classList.toggle("danger", !!danger);

      openSheet(sheet);

      function close(result) {
        closeSheet(sheet);
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        sheet.removeEventListener("click", onBackdrop);
        resolve(result);
      }
      const onOk = () => close(true);
      const onCancel = () => close(false);
      const onBackdrop = (e) => { if (e.target === sheet) close(false); };
      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      sheet.addEventListener("click", onBackdrop);
    });
  }

  function infoSheet({ title, message }) {
    return confirmSheet({ title, message, confirmLabel: "OK", cancelLabel: "" }).then(() => {});
  }

  // Listen-Picker (z. B. Alternativübungen). Liefert den gewählten value oder null.
  // Optional `searchable`: blendet ein Suchfeld ein, das die Optionen live filtert
  // (für lange Listen wie das gesamte Übungs-Repertoire).
  function pickSheet(title, items, { searchable = false } = {}) {
    return new Promise((resolve) => {
      const sheet = $("#picker");
      $("#picker-title").textContent = title;
      const list = $("#picker-list");
      const cancelBtn = $("#picker-cancel");
      const search = $("#picker-search");

      // Optionen anhand des Filtertexts (Label + Sub) rendern.
      function renderOptions(filter = "") {
        const q = filter.trim().toLowerCase();
        const matches = items.filter(it =>
          !q || `${it.label} ${it.sub || ""}`.toLowerCase().includes(q));
        list.innerHTML = matches.length
          ? matches.map(it => `
            <button class="picker-option" data-idx="${items.indexOf(it)}">
              <span class="picker-option-label">${escapeHtml(it.label)}</span>
              ${it.sub ? `<span class="picker-option-sub">${escapeHtml(it.sub)}</span>` : ""}
            </button>`).join("")
          : `<p class="picker-empty">Keine Übung gefunden.</p>`;
      }

      search.classList.toggle("hidden", !searchable);
      search.value = "";
      renderOptions();
      openSheet(sheet);
      if (searchable) requestAnimationFrame(() => search.focus());

      function close(result) {
        closeSheet(sheet);
        list.removeEventListener("click", onListClick);
        cancelBtn.removeEventListener("click", onCancel);
        sheet.removeEventListener("click", onBackdrop);
        search.removeEventListener("input", onSearch);
        resolve(result);
      }
      const onListClick = (e) => {
        const btn = e.target.closest(".picker-option");
        if (!btn) return;
        close(items[parseInt(btn.dataset.idx)].value);
      };
      const onSearch = (e) => renderOptions(e.target.value);
      const onCancel = () => close(null);
      const onBackdrop = (e) => { if (e.target === sheet) close(null); };
      list.addEventListener("click", onListClick);
      cancelBtn.addEventListener("click", onCancel);
      sheet.addEventListener("click", onBackdrop);
      search.addEventListener("input", onSearch);
    });
  }

  // Punkt 6: Übung im laufenden Workout gegen eine hinterlegte Alternative tauschen.
  // Sätze/Wdh./Pause der aktuellen Übung bleiben erhalten; die neue Übung wird mit
  // ihrem letzten Stand (falls vorhanden) vorbelegt.
  function replaceExercise(exI, newId) {
    const exObj = state.workout.exercises[exI];
    const spec = { sets: exObj.sets.length, repsLow: exObj.repsLow, repsHigh: exObj.repsHigh, rest: exObj.rest };
    const replacement = buildWorkoutExercise(newId, spec, getLastSessionForDay(state.currentDay), loadLastWeights());
    replacement.expanded = true;
    state.workout.exercises[exI] = replacement;
    applyEnergyAdjustment(); // aktiven Marker auch auf die neue Übung anwenden
    renderWorkout();
  }
  // Spontan eine Übung NUR für diese Einheit ergänzen (session-only). Öffnet das
  // gesamte Repertoire (ohne bereits enthaltene) mit Suche; die Wahl wird mit
  // Default-Schema ans Ende gehängt und als „Zusatz heute" markiert.
  async function addExerciseToSession() {
    if (!state.workout) return;
    const present = new Set(state.workout.exercises.map(e => e.id));
    const choices = Object.keys(EXERCISES)
      .filter(id => !present.has(id))
      .map(id => ({ value: id, label: EXERCISES[id].name, sub: EXERCISES[id].target }))
      .sort((a, b) => a.label.localeCompare(b.label, "de"));
    if (!choices.length) {
      await infoSheet({ title: "Alles dabei", message: "Alle Übungen sind bereits in dieser Einheit." });
      return;
    }
    const chosen = await pickSheet("Übung hinzufügen", choices, { searchable: true });
    if (!chosen) return;
    const spec = { sets: 3, repsLow: 10, repsHigh: 12, rest: state.settings.defaultRest };
    const ex = buildWorkoutExercise(chosen, spec, getLastSessionForDay(state.currentDay), loadLastWeights());
    ex.addedInSession = true;
    ex.expanded = true;
    state.workout.exercises.push(ex);
    applyEnergyAdjustment(); // aktiven Marker auch auf die neue Übung anwenden
    renderWorkout();
    const cards = $("#exercise-list").children;
    const lastCard = cards[cards.length - 1];
    if (lastCard) requestAnimationFrame(() => lastCard.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  async function openSwap(exI) {
    const meta = EXERCISES[state.workout.exercises[exI].id] || {};
    const alts = (meta.alternatives || []).filter(id => EXERCISES[id]);
    if (!alts.length) return;
    const chosen = await pickSheet("Übung tauschen", alts.map(id => ({
      value: id, label: EXERCISES[id].name, sub: EXERCISES[id].target
    })));
    if (chosen) replaceExercise(exI, chosen);
  }

  // ─── Impro-Baukasten ─────────────────────────────────
  // Muskelgruppen (Chips) filtern die Liste, die Suche geht über alles.
  // Antippen wählt/abwählt; die Reihenfolge des Antippens ist die Trainings-
  // Reihenfolge. Die letzte Auswahl ist beim nächsten Mal vorausgewählt.
  const improState = { dayKey: "I", selected: [], open: null, query: "" };

  function improGroupsOf(day, id) {
    const ex = EXERCISES[id] || {};
    if (Array.isArray(ex.improRegions)) return day.regions.filter(r => ex.improRegions.includes(r.key));
    const muscles = ex.muscles || [];
    return day.regions.filter(r => r.muscles.some(m => muscles.includes(m)));
  }
  function buildImproExercise(day, id, last, lastWeights) {
    const spec = { sets: day.sets, repsLow: day.repsLow, repsHigh: day.repsHigh, rest: day.rest };
    const ex = buildWorkoutExercise(id, spec, last, lastWeights);
    const g = improGroupsOf(day, id)[0];
    // Gruppen-Bezug mitführen → „Wechseln" bietet Übungen derselben Gruppe an.
    if (g) { ex.slotKey = g.key; ex.region = g.label; ex.muscles = g.muscles; }
    ex.spec = spec;
    return ex;
  }
  function openImproBuilder(dayKey) {
    const last = loadJSON("improLast", []);
    improState.dayKey = dayKey;
    improState.selected = (Array.isArray(last) ? last : []).filter(id => EXERCISES[id]);
    // Erste Region offen — von dort aus geht man die Regionen durch.
    improState.open = (PLAN[dayKey] && PLAN[dayKey].regions[0]) ? PLAN[dayKey].regions[0].key : null;
    improState.query = "";
    const q = $("#impro-query"); if (q) q.value = "";
    renderImproBuilder();
    showView("impro");
  }
  function normSearch(t) {
    return String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  // Gruppen für den Baukasten: Regionen aus dem Plan + „Weitere" (z. B. Arme).
  function improGroups(day) {
    const ids = Object.keys(EXERCISES).sort((a, b) => EXERCISES[a].name.localeCompare(EXERCISES[b].name, "de"));
    const groups = day.regions.map(r => ({ key: r.key, label: r.label,
      ids: ids.filter(id => improGroupsOf(day, id).some(g => g.key === r.key)) }));
    const rest = ids.filter(id => !improGroupsOf(day, id).length);
    if (rest.length) groups.push({ key: "weitere", label: "Weitere", ids: rest });
    return groups;
  }
  function renderImproBuilder() {
    const day = PLAN[improState.dayKey];
    if (!day) return;
    const sel = improState.selected;
    const groups = improGroups(day);
    const row = (id) => {
      const on = sel.includes(id);
      const ex = EXERCISES[id];
      return `<button class="impro-pick${on ? " on" : ""}" data-pick="${id}" aria-pressed="${on}">
          <span class="impro-fig">${ex.svg}</span>
          <span class="impro-main"><b>${escapeHtml(ex.name)}</b><span>${escapeHtml(ex.target)}</span></span>
          <span class="impro-check">${on ? `<i>${sel.indexOf(id) + 1}</i>` : ICONS.plus}</span>
        </button>`;
    };

    const q = normSearch(improState.query.trim());
    const list = $("#impro-list");
    if (q) {
      // Suche: flache Trefferliste über alle Regionen (jede Übung einmal).
      const hits = [...new Set(groups.flatMap(g => g.ids))].filter(id =>
        normSearch(`${EXERCISES[id].name} ${EXERCISES[id].target} ${(EXERCISES[id].muscles || []).join(" ")} ${EXERCISES[id].equipment}`).includes(q));
      list.innerHTML = hits.length
        ? `<div class="impro-group impro-hits">${hits.map(row).join("")}</div>`
        : `<p class="picker-empty">Keine Übung gefunden.</p>`;
    } else {
      // Regionen nacheinander: aufklappbare Karten, immer nur eine offen.
      // Kopf zeigt die Anzahl gewählter Übungen und deren Namen.
      list.innerHTML = groups.map((g, gi) => {
        const open = improState.open === g.key;
        const chosen = sel.filter(id => g.ids.includes(id));
        const next = groups[gi + 1];
        return `<section class="impro-region${open ? " open" : ""}${chosen.length ? " has" : ""}" data-group="${g.key}">
          <button class="impro-region-head" data-toggle="${g.key}" aria-expanded="${open}">
            <span class="impro-region-title">
              <b>${escapeHtml(g.label)}</b>
              <span>${chosen.length ? escapeHtml(chosen.map(id => EXERCISES[id].name).join(" · ")) : `${g.ids.length} Übungen`}</span>
            </span>
            ${chosen.length ? `<span class="impro-region-count">${chosen.length}</span>` : ""}
            <span class="impro-region-chev">${ICONS.chevD}</span>
          </button>
          ${open ? `<div class="impro-group">${g.ids.map(row).join("")}</div>
            ${next ? `<button class="impro-next" data-toggle="${next.key}">Weiter zu ${escapeHtml(next.label)} ${ICONS.chevR}</button>` : ""}` : ""}
        </section>`;
      }).join("");
    }

    const start = $("#impro-start");
    start.disabled = !sel.length;
    start.innerHTML = sel.length ? `${ICONS.play} Los geht's · ${sel.length} ${sel.length === 1 ? "Übung" : "Übungen"}` : "Übungen wählen";
    $("#impro-clear").hidden = !sel.length;
  }
  function wireImproBuilder() {
    $("#impro-list").addEventListener("click", (e) => {
      const t = e.target.closest("[data-toggle]");
      if (t) {
        const key = t.dataset.toggle;
        improState.open = improState.open === key && t.classList.contains("impro-region-head") ? null : key;
        renderImproBuilder();
        const sec = $(`#impro-list .impro-region[data-group="${key}"]`);
        if (sec && improState.open === key) sec.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      const b = e.target.closest("[data-pick]"); if (!b) return;
      const id = b.dataset.pick;
      const i = improState.selected.indexOf(id);
      if (i >= 0) improState.selected.splice(i, 1); else improState.selected.push(id);
      haptic(10);
      renderImproBuilder();
    });
    $("#impro-query").addEventListener("input", (e) => { improState.query = e.target.value; renderImproBuilder(); });
    $("#impro-clear").addEventListener("click", () => { improState.selected = []; renderImproBuilder(); });
    $("#back-from-impro").addEventListener("click", () => showView("home"));
    $("#impro-start").addEventListener("click", () => {
      const ids = improState.selected.filter(id => EXERCISES[id]);
      if (!ids.length) return;
      saveJSON("improLast", ids);
      startWorkout(improState.dayKey, ids);
    });
  }

  // Übung aus der laufenden Einheit entfernen (nur diese Einheit). Mit bereits
  // abgehakten Sätzen erst nachfragen — die gingen sonst verloren.
  async function removeExerciseFromSession(exI) {
    const ex = state.workout && state.workout.exercises[exI];
    if (!ex) return;
    const done = (ex.sets || []).filter(s => s.done).length;
    const name = EXERCISES[ex.id] ? EXERCISES[ex.id].name : (ex.region || "Übung");
    if (done) {
      const ok = await confirmSheet({ title: `${name} entfernen?`, message: `${done} ${done === 1 ? "abgehakter Satz geht" : "abgehakte Sätze gehen"} dabei verloren.`, confirmLabel: "Entfernen", danger: true });
      if (!ok) return;
    }
    state.workout.exercises.splice(exI, 1);
    touchWorkout();
    saveActiveSession();
    renderWorkout();
  }

  // ─── Impro-Tag: Region-Slots füllen (ältere, noch offene Einheiten) ─
  // Öffnet einen nach Muskelgruppe gefilterten Picker für den Slot an exIdx.
  // Bereits in anderen Slots gewählte Übungen werden ausgeblendet (keine Dopplung).
  async function chooseImproExercise(exIdx) {
    if (!state.workout) return;
    const slot = state.workout.exercises[exIdx];
    if (!slot) return;
    const region = slot.region;
    const muscles = slot.muscles || [];
    const taken = new Set(
      state.workout.exercises.filter((e, i) => i !== exIdx && e.id).map(e => e.id)
    );
    const choices = Object.keys(EXERCISES)
      .filter(id => !taken.has(id))
      .filter(id => (EXERCISES[id].muscles || []).some(m => muscles.includes(m)))
      .map(id => ({ value: id, label: EXERCISES[id].name, sub: EXERCISES[id].target }))
      .sort((a, b) => a.label.localeCompare(b.label, "de"));
    if (!choices.length) {
      await infoSheet({ title: region, message: "Keine passende Übung im Repertoire (alle schon gewählt?)." });
      return;
    }
    const chosen = await pickSheet(`${region}: Übung wählen`, choices, { searchable: true });
    if (!chosen) return;
    const spec = slot.spec || { sets: 3, repsLow: 10, repsHigh: 12, rest: state.settings.defaultRest };
    const ex = buildWorkoutExercise(chosen, spec, getLastSessionForDay(state.currentDay), loadLastWeights());
    // Slot-Bezug mitführen, damit die Übung später wieder gewechselt werden kann.
    ex.slotKey = slot.slotKey;
    ex.region = region;
    ex.muscles = muscles;
    ex.spec = spec;
    ex.expanded = true;
    state.workout.exercises[exIdx] = ex;
    applyEnergyAdjustment(); // aktiven Marker auch auf die neue Übung anwenden
    renderWorkout();
  }

  // ─── Übungsdetail-Screen ─────────────────────────────
  function fmtRest(sec) {
    const s = Math.max(0, parseInt(sec, 10) || 0);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  function openExerciseDetail(exIdx) {
    state.detailExIdx = exIdx;
    renderExerciseDetail();
    showView("exercise");
  }
  function renderExerciseDetail() {
    const ex = state.workout.exercises[state.detailExIdx];
    if (!ex) return;
    const meta = EXERCISES[ex.id];
    $("#detail-title").textContent = meta.name;
    $("#detail-sub").textContent = meta.target;
    $("#detail-figure").innerHTML = meta.svg;

    const tags = [meta.equipment, ...(meta.muscles || []), meta.kneeFriendly ? "Knieschonend" : null].filter(Boolean);
    $("#detail-tags").innerHTML = tags.map(t => `<span class="tag">${escapeHtml(t)}</span>`).join("");

    const ob = lastBest(ex);
    const scheme = [
      { l: "Sätze", v: ex.metric === "duration" ? `${ex.sets.length} × Halten` : `${ex.sets.length} × ${ex.repsLow}–${ex.repsHigh}${meta.repsPerDirection ? " / Richtung" : ""}` },
      { l: "Pause", v: fmtRest(ex.rest) },
      { l: "Letztes", v: ob ? formatLastBest(ex, ob) : "–" }
    ];
    $("#detail-scheme").innerHTML = scheme.map(s =>
      `<div class="scheme"><span class="ovl">${s.l}</span><b>${escapeHtml(String(s.v))}</b></div>`).join("");

    const segHost = $("#detail-seg");
    segHost.innerHTML = ex.unilateral ? segHTML(ex, state.detailExIdx) : "";
    segHost.querySelectorAll(".seg button").forEach(b => b.addEventListener("click", () => {
      ex.split = b.dataset.split === "1";
      saveActiveSession();
      renderExerciseDetail();
    }));

    $("#detail-note").innerHTML =
      `<span class="ovl note-ovl">${ICONS.info} Ausführung</span><p>${escapeHtml(meta.notes || "")}</p>`;

    const alts = (meta.alternatives || []).filter(id => EXERCISES[id]);
    const altHost = $("#detail-alts");
    altHost.innerHTML = alts.length
      ? `<p class="section-label">Alternativen</p><div class="alt-list">${alts.map(id => `
          <button class="alt" data-alt="${id}">
            <span class="alt-figure">${EXERCISES[id].svg}</span>
            <span class="alt-main"><b>${escapeHtml(EXERCISES[id].name)}</b><span>${escapeHtml(EXERCISES[id].equipment || "")}</span></span>
            <span class="alt-swap">${ICONS.swap}</span>
          </button>`).join("")}</div>`
      : "";
    altHost.querySelectorAll(".alt").forEach(btn => btn.addEventListener("click", () => {
      replaceExercise(state.detailExIdx, btn.dataset.alt);
      showView("workout");
    }));
  }

  // ─── Kalender ────────────────────────────────────────
  const calendarState = { year: null, month: null, selectedDayKey: null };

  function ymdKey(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  // Lesbare Satz-Zusammenfassung für den Kalender — beidseitig oder L/R-getrennt.
  // Werte werden escaped, da sie (über Import) aus fremdem JSON stammen können.
  function formatSetSummary(s) {
    const v = (x) => escapeHtml(x ?? "–");
    if (s.metric === "duration") return `${v(s.duration)} s`;
    if (s.split || s.weightL != null || s.weightR != null || s.repsL != null || s.repsR != null) {
      const side = (w, r) => `${v(w)}×${v(r)}`;
      return `L ${side(s.weightL, s.repsL)} · R ${side(s.weightR, s.repsR)}`;
    }
    return `${v(s.weight)} kg × ${v(s.reps)}`;
  }

  // Warm-up-Zeile für die Session-Detailansicht — zeigt, was gemacht wurde.
  // Liest das aktuelle (v: 2) und das alte Format ({mode, cardio}).
  // Alte Sessions ohne Warm-up-Feld liefern "" → es wird nichts angezeigt.
  function formatWarmup(wu) {
    if (!wu || typeof wu !== "object") return "";
    if (wu.v === 2) {
      const parts = [];
      if (wu.cardio) {
        const c = { ...wu.cardio, distance: wu.cardio.distance ?? "", minutes: wu.cardio.minutes ?? "" };
        parts.push(cardioShort(c));
      }
      if (Array.isArray(wu.mobility) && wu.mobility.length) {
        parts.push("Mobility: " + wu.mobility.map(m => (m && m.label) || m).join(", "));
      }
      return parts.length ? `Warm-up: ${parts.join(" · ")}` : "";
    }
    if (wu.mode === "cardio" && wu.cardio) {
      const c = { ...wu.cardio, distance: wu.cardio.distance ?? "", minutes: wu.cardio.minutes ?? "" };
      return `Warm-up: ${cardioShort(c)}`;
    }
    if (wu.mode === "mobility") return "Warm-up: Mobility";
    return "";
  }

  // Marker-Chips für die Session-Detailansicht. Alte Sessions ohne Feld → "".
  function flagsHTML(flags) {
    if (!Array.isArray(flags) || !flags.length) return "";
    return `<div class="calendar-session-flags">${flags
      .map(k => `<span class="calendar-session-flag">${escapeHtml(flagLabel(k))}</span>`)
      .join("")}</div>`;
  }

  function groupHistoryByDay() {
    const map = {};
    for (const session of loadHistory()) {
      const d = new Date(session.date);
      const key = ymdKey(d);
      if (!map[key]) map[key] = [];
      map[key].push(session);
    }
    return map;
  }

  function renderCalendar() {
    const now = new Date();
    if (calendarState.year == null) {
      calendarState.year = now.getFullYear();
      calendarState.month = now.getMonth();
    }
    const { year, month } = calendarState;
    const monthName = new Date(year, month, 1).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
    $("#cal-month").textContent = monthName.charAt(0).toUpperCase() + monthName.slice(1);

    const firstOfMonth = new Date(year, month, 1);
    // Montag=0 ... Sonntag=6
    const leading = (firstOfMonth.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const grid = $("#cal-grid");
    grid.innerHTML = "";

    const byDay = groupHistoryByDay();
    const todayKey = ymdKey(now);

    for (let i = 0; i < leading; i++) {
      const cell = document.createElement("div");
      cell.className = "calendar-day empty";
      grid.appendChild(cell);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const dayDate = new Date(year, month, d);
      const key = ymdKey(dayDate);
      const cell = document.createElement("div");
      cell.className = "calendar-day";
      cell.textContent = String(d);
      if (key === todayKey) cell.classList.add("today");
      if (byDay[key]) cell.classList.add("has-workout");
      // Jeder Tag ist antippbar — auch leere (dort: Training nachtragen).
      // Zukünftige Tage nicht: dort gibt es nichts nachzutragen.
      if (key <= todayKey) {
        cell.classList.add("pickable");
        if (calendarState.selectedDayKey === key) cell.classList.add("selected");
        cell.dataset.dayKey = key;
        cell.setAttribute("role", "button");
        cell.addEventListener("click", () => {
          calendarState.selectedDayKey = key;
          renderCalendar();
        });
      } else {
        cell.classList.add("future");
      }
      grid.appendChild(cell);
    }

    renderCalendarDetail(byDay);
  }

  function renderCalendarDetail(byDay) {
    const host = $("#cal-detail");
    const key = calendarState.selectedDayKey;
    if (!key) { host.innerHTML = ""; return; }
    const sessions = byDay[key] || [];
    const dateLabel = formatDayLabel(key);
    const addBtn = `<button class="add-ex-btn calendar-add-day" data-add-day="${key}">${ICONS.plus} ${sessions.length ? "Weiteres Training" : "Training"} für diesen Tag eintragen</button>`;
    host.innerHTML = `<div class="calendar-session-date">${dateLabel}</div>` +
      (sessions.length ? "" : `<p class="calendar-empty">Kein Training eingetragen.</p>`) +
      sessions.map(session => {
        const day = PLAN[session.day];
        const dayTitle = escapeHtml(day ? day.title : session.day);
        const t = sessionTonnage(session);
        const warmupLine = formatWarmup(session.warmup);
        const warmupHtml = warmupLine
          ? `<div class="calendar-session-warmup">${escapeHtml(warmupLine)}</div>`
          : "";
        const flagsHtml = flagsHTML(session.flags);
        const exHtml = session.exercises.map(ex => {
          const meta = EXERCISES[ex.id];
          const name = escapeHtml(meta ? meta.name : ex.id);
          const sets = ex.sets
            .filter(s => s.done)
            .map(formatSetSummary)
            .join(" · ");
          if (!sets) return "";
          return `<div class="calendar-session-ex">
            <span class="calendar-session-ex-name">${name}</span>
            <div class="calendar-session-ex-sets">${sets}</div>
          </div>`;
        }).join("");
        return `<div class="calendar-session">
          <div class="calendar-session-head">
            <span class="calendar-session-day">${dayTitle}</span>
            <div class="calendar-session-head-right">
              <span class="calendar-session-tonnage">${formatKg(t)} kg</span>
              <button class="calendar-session-edit" data-edit-id="${escapeHtml(session.id)}" aria-label="Training bearbeiten">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>
              </button>
              <button class="calendar-session-delete" data-session-id="${escapeHtml(session.id)}" aria-label="Training löschen">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>
            </div>
          </div>
          ${flagsHtml}
          ${warmupHtml}
          ${exHtml}
        </div>`;
      }).join("");

    host.insertAdjacentHTML("beforeend", addBtn);
    host.querySelector("[data-add-day]").addEventListener("click", () => openSessionEditor(key));
    host.querySelectorAll(".calendar-session-delete").forEach(btn => {
      btn.addEventListener("click", () => deleteSession(btn.dataset.sessionId));
    });
    host.querySelectorAll(".calendar-session-edit").forEach(btn => {
      btn.addEventListener("click", () => editSessionInEditor(btn.dataset.editId));
    });
  }

  // Löscht genau eine Session anhand ihres ISO-Datums (eindeutig, ms-genau)
  // nach kurzer Bestätigung. Danach Kalender neu rendern — fällt der Tag dabei
  // leer, räumt renderCalendarDetail die Detailansicht selbst auf.
  async function deleteSession(sessionId) {
    const ok = await confirmSheet({
      title: "Training löschen?",
      message: "Dieser Trainingseintrag wird unwiderruflich entfernt.",
      confirmLabel: "Löschen",
      cancelLabel: "Abbrechen",
      danger: true
    });
    if (!ok) return;
    const history = loadHistory().filter(s => s.id !== sessionId);
    saveHistory(history);
    rebuildLastWeights(); // Carry-Forward-Cache an den neuen Stand anpassen
    renderCalendar();
  }

  // ─── Training manuell eintragen / bearbeiten ─────────
  // Schreibt in DENSELBEN history-Store wie eine live geloggte Einheit
  // (über serializeSet → exakt gleiches Format), sortiert die History
  // chronologisch und baut den lastWeights-Cache neu auf. Kein paralleler Store.
  let editorSession = null;
  const TRASH_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;

  // lastWeights aus der (chronologisch sortierten) History neu aufbauen —
  // gleiche Regel wie finishWorkout: markierte Tage zählen nicht, pro Übung
  // gewinnt der jüngste gültige Wert (repValueForStore).
  // Übungen, die im Verlauf gar nicht (mehr) vorkommen — z. B. aus früher
  // gekappten Einträgen —, behalten ihren bisherigen Wert statt zu verschwinden.
  function rebuildLastWeights() {
    const lw = {};
    const inHistory = new Set();
    const hist = loadHistory().slice().sort((a, b) => new Date(a.date) - new Date(b.date));
    for (const session of hist) {
      for (const ex of session.exercises) inHistory.add(ex.id);
      if (Array.isArray(session.flags) && session.flags.length) continue;
      for (const ex of session.exercises) {
        const rep = repValueForStore(ex); // arbeitet auf der gespeicherten {id,sets}-Form
        if (rep != null) lw[ex.id] = rep;
      }
    }
    const old = loadLastWeights();
    for (const id of Object.keys(old)) if (!inHistory.has(id)) lw[id] = old[id];
    saveLastWeights(lw);
  }

  // History chronologisch (aufsteigend) sichern. Hält die Annahme „neueste am
  // Ende" für getLastSessionForDay/Recap intakt. Bewusst KEINE Obergrenze mehr
  // (früher 100 → ältere Trainings gingen still verloren).
  function saveHistorySorted(history) {
    history.sort((a, b) => new Date(a.date) - new Date(b.date));
    saveHistory(history);
  }

  // YYYY-MM-DD → eindeutiger ISO-Timestamp am selben (lokalen) Kalendertag.
  // Mittag + Sekunden-Bump, falls an dem Tag schon Sessions liegen, damit `date`
  // eindeutig bleibt (deleteSession/Ersetzen arbeiten per date).
  function uniqueISOForDay(ymd, excludeId) {
    const [y, m, d] = ymd.split("-").map(Number);
    return uniqueISO(new Date(y, m - 1, d, 12, 0, 0, 0), loadHistory(), excludeId);
  }

  function emptyEditorSet(ex) {
    return ex.metric === "duration"
      ? { duration: "", done: true }
      : { weight: "", reps: "", weightL: "", repsL: "", weightR: "", repsR: "", done: true };
  }

  // Editor-Übung aus einer gespeicherten Session-Übung rekonstruieren.
  function editorExerciseFromStored(stored) {
    const meta = EXERCISES[stored.id] || {};
    const ex = buildWorkoutExercise(stored.id,
      { sets: Math.max(1, stored.sets.length), repsLow: 10, repsHigh: 12, rest: state.settings.defaultRest },
      null, {});
    ex.split = !!(meta.unilateral && stored.sets.some(s => s && s.split));
    // Nur tatsächlich abgehakte Sätze übernehmen: nicht abgehakte (vorbelegte)
    // Sätze würden sonst beim Speichern als „erledigt" gezählt.
    const doneSets = stored.sets.filter(s => s && s.done);
    if (!doneSets.length) { ex.sets = [emptyEditorSet(ex)]; return ex; }
    ex.sets = doneSets.map(s => ex.metric === "duration"
      ? { duration: s.duration ?? "", done: true }
      : {
          weight:  s.weight  ?? "", reps:  s.reps  ?? "",
          weightL: s.weightL ?? "", repsL: s.repsL ?? "",
          weightR: s.weightR ?? "", repsR: s.repsR ?? "",
          done: true
        });
    return ex;
  }

  // `ymd` ist ein lokaler "YYYY-MM-DD"-String (oder leer → heute). Bewusst kein
  // ISO-Umweg, damit der Kalendertag nicht über Zeitzonen kippt.
  function openSessionEditor(ymd) {
    editorSession = {
      editingId: null, day: Object.keys(PLAN)[0], dateInput: ymd || ymdKey(new Date()),
      flags: [], warmup: { mode: "mobility" }, extra: {}, exercises: []
    };
    renderSessionEditor();
    showView("sessionEditor");
  }

  function editSessionInEditor(sessionId) {
    const session = loadHistory().find(s => s.id === sessionId);
    if (!session) return;
    // Alles, was der Editor nicht selbst bearbeitet (Warm-up, Start-/Endzeit,
    // künftige Felder), wird 1:1 durchgereicht — nichts geht beim Speichern verloren.
    const { id, date, day, flags, warmup, exercises, ...extra } = session;
    editorSession = {
      editingId: id,
      origDate: date,
      day: PLAN[day] ? day : Object.keys(PLAN)[0],
      dateInput: ymdKey(new Date(date)),
      flags: Array.isArray(flags) ? flags.slice() : [],
      warmup: warmup || { mode: "mobility" },
      extra,
      exercises: exercises.map(editorExerciseFromStored)
    };
    renderSessionEditor();
    showView("sessionEditor");
  }

  async function editorAddExercise() {
    if (!editorSession) return;
    const present = new Set(editorSession.exercises.map(e => e.id));
    const choices = Object.keys(EXERCISES)
      .filter(id => !present.has(id))
      .map(id => ({ value: id, label: EXERCISES[id].name, sub: EXERCISES[id].target }))
      .sort((a, b) => a.label.localeCompare(b.label, "de"));
    if (!choices.length) { await infoSheet({ title: "Alles dabei", message: "Alle Übungen sind bereits eingetragen." }); return; }
    const chosen = await pickSheet("Übung hinzufügen", choices, { searchable: true });
    if (!chosen) return;
    // Felder leer starten (manuelle Eingabe), Struktur/Typ kommen aus der Übung.
    const ex = buildWorkoutExercise(chosen, { sets: 3, repsLow: 10, repsHigh: 12, rest: state.settings.defaultRest }, null, {});
    ex.sets = ex.sets.map(() => emptyEditorSet(ex));
    editorSession.exercises.push(ex);
    renderSessionEditor();
  }

  function editorSetRowHTML(ex, exIdx, sIdx) {
    const s = ex.sets[sIdx];
    const v = (x) => (x === "" || x == null) ? "" : escapeHtml(String(x));
    const field = (f, label, val, step) =>
      `<label class="editor-field"><span>${label}</span>
        <input type="number" inputmode="decimal" min="0" step="${step}" data-ex="${exIdx}" data-set="${sIdx}" data-f="${f}" value="${v(val)}"></label>`;
    let fields;
    if (ex.metric === "duration") {
      fields = field("duration", "Sek.", s.duration, "1");
    } else if (ex.split) {
      fields = field("weightL", "L kg", s.weightL, "0.5") + field("repsL", "L Wdh", s.repsL, "1")
             + field("weightR", "R kg", s.weightR, "0.5") + field("repsR", "R Wdh", s.repsR, "1");
    } else {
      fields = field("weight", ex.inverseProgression ? "Gegengew." : "kg", s.weight, "0.5")
             + field("reps", EXERCISES[ex.id]?.repsPerDirection ? "Wdh/Richt." : "Wdh", s.reps, "1");
    }
    return `<div class="editor-set">
      <span class="editor-set-n">${sIdx + 1}</span>
      <div class="editor-fields">${fields}</div>
      <button class="editor-set-del" data-del-set="${exIdx}-${sIdx}" aria-label="Satz entfernen">${ICONS.minus}</button>
    </div>`;
  }

  function renderSessionEditor() {
    const host = $("#editor-body");
    if (!host || !editorSession) return;
    $("#editor-title").textContent = editorSession.editingId ? "Training bearbeiten" : "Training eintragen";

    const planChips = Object.keys(PLAN).map(k =>
      `<button class="editor-plan-chip${k === editorSession.day ? " on" : ""}" data-plan="${k}">${escapeHtml(PLAN[k].title)}</button>`
    ).join("");

    const exHTML = editorSession.exercises.map((ex, i) => {
      const meta = EXERCISES[ex.id] || {};
      return `<div class="editor-ex">
        <div class="editor-ex-head">
          <span class="editor-ex-fig" aria-hidden="true">${meta.svg || ""}</span>
          <div class="editor-ex-meta"><h3>${escapeHtml(meta.name || ex.id)}</h3><p>${escapeHtml(meta.target || "")}</p></div>
          <button class="editor-ex-del" data-del-ex="${i}" aria-label="Übung entfernen">${TRASH_SVG}</button>
        </div>
        ${ex.unilateral ? `<div class="seg editor-seg">
            <button data-split-ex="${i}" data-split="0" class="${ex.split ? "" : "on"}">Beidseitig</button>
            <button data-split-ex="${i}" data-split="1" class="${ex.split ? "on" : ""}">L / R</button>
          </div>` : ""}
        <div class="editor-sets">${ex.sets.map((_, si) => editorSetRowHTML(ex, i, si)).join("")}</div>
        <button class="editor-add-set" data-add-set="${i}">${ICONS.plus} Satz</button>
      </div>`;
    }).join("");

    host.innerHTML = `
      <div class="editor-top">
        <label class="editor-date-row"><span>Datum</span>
          <input type="date" id="editor-date" value="${escapeHtml(editorSession.dateInput)}"></label>
      </div>
      <p class="section-label">Plan</p>
      <div class="editor-plans">${planChips}</div>
      <p class="section-label">Marker</p>
      <div class="editor-plans">${FLAG_DEFS.map(d =>
        `<button class="editor-plan-chip${editorSession.flags.includes(d.key) ? " on" : ""}" data-flag="${d.key}" aria-pressed="${editorSession.flags.includes(d.key)}">${escapeHtml(d.label)}</button>`
      ).join("")}</div>
      <p class="section-label">Übungen</p>
      <div class="editor-ex-list">${exHTML || `<p class="editor-empty">Noch keine Übung — füge unten eine hinzu.</p>`}</div>
      <button class="add-ex-btn" id="editor-add-ex">${ICONS.plus} Übung hinzufügen</button>
      <button class="finish-btn" id="editor-save">Speichern</button>`;

    $("#editor-date").addEventListener("change", (e) => { editorSession.dateInput = e.target.value; });
    host.querySelectorAll(".editor-plan-chip[data-plan]").forEach(b => b.addEventListener("click", () => {
      editorSession.day = b.dataset.plan; renderSessionEditor();
    }));
    host.querySelectorAll(".editor-plan-chip[data-flag]").forEach(b => b.addEventListener("click", () => {
      const k = b.dataset.flag, f = editorSession.flags;
      editorSession.flags = f.includes(k) ? f.filter(x => x !== k) : [...f, k];
      renderSessionEditor();
    }));
    host.querySelectorAll(".editor-field input").forEach(inp => {
      inp.addEventListener("input", (e) => {
        const exi = +e.target.dataset.ex, si = +e.target.dataset.set, f = e.target.dataset.f;
        const raw = e.target.value.trim().replace(",", ".");
        editorSession.exercises[exi].sets[si][f] = raw === "" ? "" : parseFloat(raw);
      });
    });
    host.querySelectorAll("[data-split-ex]").forEach(b => b.addEventListener("click", () => {
      editorSession.exercises[+b.dataset.splitEx].split = b.dataset.split === "1";
      renderSessionEditor();
    }));
    host.querySelectorAll("[data-add-set]").forEach(b => b.addEventListener("click", () => {
      const ex = editorSession.exercises[+b.dataset.addSet];
      ex.sets.push(emptyEditorSet(ex));
      renderSessionEditor();
    }));
    host.querySelectorAll("[data-del-set]").forEach(b => b.addEventListener("click", () => {
      const [exi, si] = b.dataset.delSet.split("-").map(Number);
      const ex = editorSession.exercises[exi];
      ex.sets.splice(si, 1);
      if (!ex.sets.length) ex.sets.push(emptyEditorSet(ex));
      renderSessionEditor();
    }));
    host.querySelectorAll("[data-del-ex]").forEach(b => b.addEventListener("click", () => {
      editorSession.exercises.splice(+b.dataset.delEx, 1); renderSessionEditor();
    }));
    $("#editor-add-ex").addEventListener("click", editorAddExercise);
    $("#editor-save").addEventListener("click", saveSessionFromEditor);
  }

  async function saveSessionFromEditor() {
    if (!editorSession) return;
    if (!editorSession.dateInput) { await infoSheet({ title: "Datum fehlt", message: "Bitte ein Datum wählen." }); return; }

    const problems = [];
    const exercisesOut = [];
    editorSession.exercises.forEach((ex) => {
      const meta = EXERCISES[ex.id] || {};
      const name = meta.name || ex.id;
      const keep = [];
      ex.sets.forEach((s, si) => {
        const label = `${name} · Satz ${si + 1}`;
        if (ex.metric === "duration") {
          if (s.duration === "" || s.duration == null) return; // leerer Satz → ignorieren
          const d = num(s.duration);
          if (!Number.isFinite(d) || d < 1) { problems.push(`${label}: Dauer ≥ 1 Sek.`); return; }
          keep.push({ duration: d, done: true });
        } else if (ex.split) {
          const allEmpty = [s.weightL, s.repsL, s.weightR, s.repsR].every(x => x === "" || x == null);
          if (allEmpty) return;
          const wl = num(s.weightL), rl = num(s.repsL), wr = num(s.weightR), rr = num(s.repsR);
          if (!Number.isFinite(rl) || rl < 1 || !Number.isFinite(rr) || rr < 1) { problems.push(`${label}: Wdh. je Seite ≥ 1`); return; }
          if ((s.weightL !== "" && s.weightL != null && (!Number.isFinite(wl) || wl < 0)) ||
              (s.weightR !== "" && s.weightR != null && (!Number.isFinite(wr) || wr < 0))) { problems.push(`${label}: Gewicht nicht negativ`); return; }
          keep.push({ split: true, weightL: s.weightL === "" ? "" : wl, repsL: rl, weightR: s.weightR === "" ? "" : wr, repsR: rr, done: true });
        } else {
          const empty = (s.weight === "" || s.weight == null) && (s.reps === "" || s.reps == null);
          if (empty) return;
          const w = num(s.weight), r = num(s.reps);
          if (!Number.isFinite(r) || r < 1) { problems.push(`${label}: Wiederholungen ≥ 1`); return; }
          if (s.weight !== "" && s.weight != null && (!Number.isFinite(w) || w < 0)) { problems.push(`${label}: Gewicht nicht negativ`); return; }
          keep.push({ weight: s.weight === "" ? "" : w, reps: r, done: true });
        }
      });
      if (keep.length) exercisesOut.push({ ex, sets: keep });
    });

    if (problems.length) { await infoSheet({ title: "Bitte prüfen", message: problems.slice(0, 6).join("\n") }); return; }
    if (!exercisesOut.length) { await infoSheet({ title: "Nichts einzutragen", message: "Füge mindestens eine Übung mit einem gültigen Satz hinzu." }); return; }

    // Tag unverändert → Uhrzeit des Originals behalten; sonst Mittag des neuen Tages.
    const orig = editorSession.origDate ? new Date(editorSession.origDate) : null;
    const iso = (orig && ymdKey(orig) === editorSession.dateInput)
      ? uniqueISO(orig, loadHistory(), editorSession.editingId)
      : uniqueISOForDay(editorSession.dateInput, editorSession.editingId);
    const session = {
      ...editorSession.extra,
      id: editorSession.editingId || newSessionId(),
      day: editorSession.day,
      date: iso,
      warmup: editorSession.warmup,
      flags: FLAG_DEFS.map(d => d.key).filter(k => editorSession.flags.includes(k)),
      exercises: exercisesOut.map(({ ex, sets }) => ({
        id: ex.id,
        sets: sets.map(s => serializeSet(s, ex)) // exakt das Live-Format
      }))
    };

    let history = loadHistory();
    if (editorSession.editingId) history = history.filter(s => s.id !== editorSession.editingId);
    history.push(session);
    saveHistorySorted(history);   // chronologisch einsortieren
    rebuildLastWeights();         // Carry-Forward-Cache neu berechnen

    const saved = new Date(iso);
    editorSession = null;
    calendarState.selectedDayKey = ymdKey(saved);
    calendarState.year = saved.getFullYear();
    calendarState.month = saved.getMonth();
    showView("calendar");
    renderCalendar();
  }

  // ─── Statistik / Auswertung ──────────────────────────
  // Komplett read-only: liest nur aus `history` + EXERCISES-Metadaten und nutzt
  // die vorhandenen Berechnungen (repValueForStore, sessionTonnage) wieder.
  let statsExId = null;

  // Maß/Einheit je Übung — metrik-bewusst (kg / Sekunden / Gegengewicht).
  function metricInfo(meta) {
    if (meta.metric === "duration") return { unit: "s", caption: "Haltedauer (Sek.)", lowerBetter: false };
    if (meta.inverseProgression) return { unit: "kg", caption: "Gegengewicht (niedriger = besser)", lowerBetter: true };
    return { unit: "kg", caption: "Arbeitsgewicht (höchstes Satzgewicht)", lowerBetter: false };
  }

  // Eine Auswertungs-Datenbasis in EINEM Durchlauf über die (sortierte) History:
  //   ex[id] = { series:[{date,value}], bestReps, bestRepsDate }
  // series = Arbeitswert je Session (repValueForStore) — exakt wie sonst.
  function statsModel() {
    const hist = loadHistory().slice().sort((a, b) => new Date(a.date) - new Date(b.date));
    const ex = {};
    for (const s of hist) {
      const d = new Date(s.date);
      for (const e of s.exercises) {
        const m = ex[e.id] || (ex[e.id] = { series: [], bestReps: null, bestRepsDate: null });
        const v = repValueForStore(e);
        if (v != null) m.series.push({ date: d, value: v });
        for (const st of e.sets) {
          if (!st.done) continue;
          const r = Math.max(num(st.reps) || 0, num(st.repsL) || 0, num(st.repsR) || 0);
          if (Number.isFinite(r) && r > 0 && (m.bestReps == null || r > m.bestReps)) { m.bestReps = r; m.bestRepsDate = d; }
        }
      }
    }
    return { hist, ex };
  }

  function fmtDateShort(d) {
    return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
  }
  function fmtDayMonth(d) {
    return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  function mondayOf(d) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }

  // Handgemachtes Linien-/Punkt-SVG (responsive via viewBox). Klassen werden in
  // styles.css gestylt → hoher Kontrast + Theming.
  function lineChartSVG(series) {
    const W = 320, H = 180, padL = 40, padR = 12, padT = 14, padB = 26;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const n = series.length;
    const values = series.map(p => p.value);
    let yMin = Math.min(...values), yMax = Math.max(...values);
    const dataMin = yMin;
    if (yMin === yMax) { const p = Math.max(1, Math.abs(yMax) * 0.1); yMin -= p; yMax += p; }
    else { const p = (yMax - yMin) * 0.12; yMin -= p; yMax += p; }
    if (dataMin >= 0 && yMin < 0) yMin = 0;
    const x = i => n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW;
    const y = v => padT + (1 - (v - yMin) / (yMax - yMin || 1)) * plotH;
    const ticks = [yMax, (yMin + yMax) / 2, yMin];
    let grid = "", ylabels = "";
    for (const t of ticks) {
      const yy = y(t).toFixed(1);
      grid += `<line class="chart-grid" x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}"/>`;
      ylabels += `<text class="chart-label" x="${padL - 6}" y="${(parseFloat(yy) + 3).toFixed(1)}" text-anchor="end">${numDe(Math.round(t))}</text>`;
    }
    const idxs = n <= 1 ? [0] : (n === 2 ? [0, 1] : [0, Math.floor((n - 1) / 2), n - 1]);
    let xlabels = "";
    for (const i of idxs) xlabels += `<text class="chart-xlabel" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${fmtDayMonth(series[i].date)}</text>`;
    const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
    let area = "", line = "";
    if (n > 1) {
      area = `<polygon class="chart-area" points="${x(0).toFixed(1)},${(padT + plotH).toFixed(1)} ${pts} ${x(n - 1).toFixed(1)},${(padT + plotH).toFixed(1)}"/>`;
      line = `<polyline class="chart-line" points="${pts}"/>`;
    }
    const dots = series.map((p, i) => `<circle class="chart-pt" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${n > 24 ? 2 : 3}"/>`).join("");
    const axis = `<line class="chart-axis" x1="${padL}" y1="${padT}" x2="${padL}" y2="${(padT + plotH).toFixed(1)}"/>`
      + `<line class="chart-axis" x1="${padL}" y1="${(padT + plotH).toFixed(1)}" x2="${W - padR}" y2="${(padT + plotH).toFixed(1)}"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Verlauf">${grid}${area}${axis}${line}${dots}${ylabels}${xlabels}</svg>`;
  }

  // Kleines Balken-SVG (Volumen pro Woche).
  function barChartSVG(bars) {
    const W = 320, H = 130, padL = 8, padR = 8, padT = 14, padB = 22;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const max = Math.max(...bars.map(b => b.value), 1);
    const n = bars.length, gap = 4;
    const bw = Math.max(4, (plotW - gap * (n - 1)) / n);
    let rects = "", labels = "";
    bars.forEach((b, i) => {
      const h = (b.value / max) * plotH;
      const xx = padL + i * (bw + gap), yy = padT + plotH - h;
      rects += `<rect class="chart-bar" x="${xx.toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="2"/>`;
      if (i === 0 || i === n - 1 || i === Math.floor((n - 1) / 2)) labels += `<text class="chart-xlabel" x="${(xx + bw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${b.label}</text>`;
    });
    const base = `<line class="chart-axis" x1="${padL}" y1="${(padT + plotH).toFixed(1)}" x2="${W - padR}" y2="${(padT + plotH).toFixed(1)}"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Volumen pro Woche">${base}${rects}${labels}</svg>`;
  }

  async function pickStatsExercise(model) {
    const ids = Object.keys(model.ex).filter(id => model.ex[id].series.length && EXERCISES[id])
      .sort((a, b) => EXERCISES[a].name.localeCompare(EXERCISES[b].name, "de"));
    if (!ids.length) return;
    const chosen = await pickSheet("Übung wählen", ids.map(id => ({
      value: id, label: EXERCISES[id].name, sub: EXERCISES[id].target
    })), { searchable: true });
    if (chosen) { statsExId = chosen; renderStats(); }
  }

  function renderStats() {
    const host = $("#stats-body");
    if (!host) return;
    const model = statsModel();
    const hist = model.hist;

    if (!hist.length) {
      host.innerHTML = `<div class="stats-empty">
        <p class="stats-empty-title">Noch keine Daten</p>
        <p class="stats-empty-text">Trag ein paar Trainings ein – dann erscheinen hier dein Gewichtsverlauf, Bestleistungen und mehr.</p>
      </div>`;
      return;
    }

    // ── Übersicht / Frequenz ──
    const now = new Date();
    const thisMonth = hist.filter(s => { const d = new Date(s.date); return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); }).length;
    const first = new Date(hist[0].date), last = new Date(hist[hist.length - 1].date);
    const weekSpan = Math.max(1, Math.round((last - first) / (7 * 864e5)) + 1);
    const perWeek = (hist.length / weekSpan).toFixed(1).replace(".", ",");
    const summary = [
      { n: String(hist.length), l: "Trainings" },
      { n: String(thisMonth), l: "diesen Monat" },
      { n: perWeek, l: "Ø / Woche" }
    ];

    // ── Gewichtsverlauf (gewählte Übung) ──
    const seriesIds = Object.keys(model.ex).filter(id => model.ex[id].series.length && EXERCISES[id]);
    if (!statsExId || !model.ex[statsExId] || !model.ex[statsExId].series.length) {
      // Default: Übung mit den meisten Datenpunkten.
      statsExId = seriesIds.sort((a, b) => model.ex[b].series.length - model.ex[a].series.length)[0] || null;
    }
    let chartHTML;
    if (!statsExId) {
      chartHTML = `<p class="stats-note">Noch keine Übung mit auswertbarem Gewicht/Dauer. Übungen, die nur Wiederholungen erfassen (z. B. Körpergewicht), erscheinen unten bei den Bestleistungen.</p>`;
    } else {
      const meta = EXERCISES[statsExId];
      const info = metricInfo(meta);
      const series = model.ex[statsExId].series;
      const vals = series.map(p => p.value);
      const best = info.lowerBetter ? Math.min(...vals) : Math.max(...vals);
      const latest = series[series.length - 1].value;
      chartHTML = `
        <button class="stats-picker" id="stats-pick">
          <span class="stats-picker-name">${escapeHtml(meta.name)}</span>
          <span class="stats-picker-chev">${ICONS.chevD}</span>
        </button>
        <p class="stats-caption">${escapeHtml(info.caption)}</p>
        <div class="chart">${lineChartSVG(series)}</div>
        <div class="stats-kv">
          <div><span class="stats-kv-n">${numDe(latest)} ${info.unit}</span><span class="stats-kv-l">zuletzt</span></div>
          <div><span class="stats-kv-n">${numDe(best)} ${info.unit}</span><span class="stats-kv-l">Bestwert</span></div>
          <div><span class="stats-kv-n">${series.length}</span><span class="stats-kv-l">Einheiten</span></div>
        </div>`;
    }

    // ── Bestleistungen (PR) je Übung ──
    const prIds = Object.keys(model.ex).filter(id => EXERCISES[id])
      .sort((a, b) => EXERCISES[a].name.localeCompare(EXERCISES[b].name, "de"));
    const prRows = prIds.map(id => {
      const meta = EXERCISES[id], m = model.ex[id], info = metricInfo(meta);
      let valStr, dateStr;
      if (m.series.length) {
        const vals = m.series.map(p => p.value);
        const bestVal = info.lowerBetter ? Math.min(...vals) : Math.max(...vals);
        const bestPt = m.series.find(p => p.value === bestVal);
        valStr = `${numDe(bestVal)} ${info.unit}`;
        dateStr = bestPt ? fmtDateShort(bestPt.date) : "";
      } else if (m.bestReps != null) {
        valStr = `${numDe(m.bestReps)} Wdh.`;
        dateStr = m.bestRepsDate ? fmtDateShort(m.bestRepsDate) : "";
      } else return "";
      return `<div class="pr-row">
        <span class="pr-name">${escapeHtml(meta.name)}</span>
        <span class="pr-val">${valStr}</span>
        <span class="pr-date">${dateStr}</span>
      </div>`;
    }).filter(Boolean).join("");

    // ── Volumen pro Woche (letzte 10) ──
    const wkMap = {};
    for (const s of hist) {
      const mo = mondayOf(new Date(s.date)), key = ymdKey(mo);
      (wkMap[key] || (wkMap[key] = { mo, total: 0 })).total += sessionTonnage(s);
    }
    const weeks = Object.values(wkMap).sort((a, b) => a.mo - b.mo).slice(-10);
    const hasVolume = weeks.some(w => w.total > 0);
    const volHTML = hasVolume
      ? `<div class="chart">${barChartSVG(weeks.map(w => ({ label: fmtDayMonth(w.mo), value: w.total })))}</div>
         <p class="stats-caption">Bewegte kg je Kalenderwoche</p>`
      : `<p class="stats-note">Noch kein Volumen erfasst (nur Wiederholungen/Zeit).</p>`;

    // ── Muskelgruppen-Verteilung (abgehakte Sätze) ──
    const muscle = {};
    for (const s of hist) for (const e of s.exercises) {
      const muscles = (EXERCISES[e.id] && EXERCISES[e.id].muscles) || [];
      const done = e.sets.filter(x => x.done).length;
      if (!done) continue;
      for (const mu of muscles) muscle[mu] = (muscle[mu] || 0) + done;
    }
    const muscleRows = Object.entries(muscle).sort((a, b) => b[1] - a[1]);
    const muscleMax = muscleRows.length ? muscleRows[0][1] : 1;
    const muscleHTML = muscleRows.length
      ? muscleRows.map(([mu, c]) => `<div class="mg-row">
          <span class="mg-name">${escapeHtml(mu)}</span>
          <span class="mg-bar"><span class="mg-fill" style="width:${Math.round((c / muscleMax) * 100)}%"></span></span>
          <span class="mg-count">${c}</span>
        </div>`).join("")
      : `<p class="stats-note">Noch keine Sätze erfasst.</p>`;

    host.innerHTML = `
      <div class="stats-summary">
        ${summary.map(c => `<div class="stats-cell"><span class="stats-n">${escapeHtml(c.n)}</span><span class="stats-l">${escapeHtml(c.l)}</span></div>`).join("")}
      </div>

      <p class="section-label">Gewichtsverlauf</p>
      <div class="stats-card">${chartHTML}</div>

      <p class="section-label">Bestleistungen</p>
      <div class="stats-card pr-list">${prRows || `<p class="stats-note">Noch keine Bestleistungen.</p>`}</div>

      <p class="section-label">Volumen pro Woche</p>
      <div class="stats-card">${volHTML}</div>

      <p class="section-label">Muskelgruppen</p>
      <div class="stats-card mg-list">${muscleHTML}</div>`;

    const pick = $("#stats-pick");
    if (pick) pick.addEventListener("click", () => pickStatsExercise(model));
  }

  // ─── Settings-Ansicht ────────────────────────────────
  function renderSettings() {
    $("#setting-name").value = state.settings.name || "";
    $("#storage-status").textContent = storageAvailable
      ? ""
      : "Hinweis: Browser-Speicher ist nicht verfügbar. Verlauf bleibt nur für diese Sitzung erhalten.";
  }

  // ─── Daten Export / Import ───────────────────────────
  function exportData() {
    return JSON.stringify({
      version: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      settings: state.settings,
      history: loadHistory(),
      lastWeights: loadLastWeights()
    }, null, 2);
  }

  async function exportToClipboard() {
    const json = exportData();
    try {
      await navigator.clipboard.writeText(json);
      await infoSheet({ title: "In Zwischenablage kopiert", message: "Speichere die Daten in Notizen, Mail oder einer Datei." });
    } catch {
      $("#export-textarea").value = json;
      openSheet($("#export-dialog"));
    }
  }

  function hideSheetDialog(id) {
    closeSheet($(id));
  }

  function importFromText(text) {
    let data;
    try { data = JSON.parse(text); }
    catch { throw new Error("Ungültiges Format — kein gültiges JSON."); }
    // Akzeptiert v1 (alt, auch als schemaVersion) und v2. Ältere Exporte
    // laufen durch dieselbe Migration (IDs ergänzen) wie gespeicherte Daten.
    const v = data?.version ?? data?.schemaVersion;
    if (!data || typeof data !== "object" || !(v >= 1 && v <= SCHEMA_VERSION)) {
      throw new Error("Unbekanntes Schema oder veraltete Version.");
    }
    if (data.settings && typeof data.settings === "object") {
      state.settings = { ...state.settings, ...data.settings };
      saveSettings();
    }
    if (Array.isArray(data.history)) {
      const h = data.history.filter(x => x && typeof x === "object" && Array.isArray(x.exercises));
      ensureSessionIds(h);
      saveHistorySorted(h);
    }
    if (data.lastWeights && typeof data.lastWeights === "object") saveLastWeights(data.lastWeights);
  }

  async function confirmAndImport(text) {
    const ok = await confirmSheet({
      title: "Daten importieren?",
      message: "Vorhandene Daten werden überschrieben.",
      confirmLabel: "Importieren",
      cancelLabel: "Abbrechen",
      danger: true
    });
    if (!ok) return false;
    try {
      importFromText(text);
      // Erfolg → Reload, wie spezifiziert
      window.location.reload();
      return true;
    } catch (e) {
      await infoSheet({ title: "Import fehlgeschlagen", message: e.message });
      return false;
    }
  }

  async function importFromClipboard() {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      $("#import-textarea").value = "";
      openSheet($("#import-dialog"));
      return;
    }
    await confirmAndImport(text);
  }

  // ─── Event-Listener ──────────────────────────────────
  function setupEvents() {
    // Zurück = Training PAUSIEREN (bleibt offen, Home zeigt „Training läuft").
    // Verwerfen gibt es nur noch bewusst im Beenden-Dialog.
    $("#back-home").addEventListener("click", () => {
      stopTimer();
      renderHome();
      showView("home");
    });

    $("#add-exercise").addEventListener("click", addExerciseToSession);

    // Beenden: dezenter Kopf-Button (immer sichtbar) + großer Button am Ende.
    $("#wk-finish").addEventListener("click", () => promptFinish({ reason: "finish" }));
    $("#wk-energy").addEventListener("click", toggleEnergy);
    $("#finish-workout").addEventListener("click", () => promptFinish({ reason: "finish" }));

    $("#open-settings").addEventListener("click", () => {
      renderSettings();
      showView("settings");
    });

    // Einstellungen sind nur von Home aus erreichbar → immer dorthin zurück
    // (ein pausiertes Training erscheint dort als „Training läuft"-Karte).
    $("#back-from-settings").addEventListener("click", () => { renderHome(); showView("home"); });

    $("#open-calendar").addEventListener("click", () => {
      renderCalendar();
      showView("calendar");
    });
    $("#back-from-calendar").addEventListener("click", () => showView("home"));

    // Statistik
    $("#open-stats").addEventListener("click", () => { renderStats(); showView("stats"); });
    $("#back-from-stats").addEventListener("click", () => showView("home"));
    wireImproBuilder();

    // Training manuell eintragen (Datum = aktuell gewählter Tag, sonst heute)
    $("#cal-add").addEventListener("click", () => {
      openSessionEditor(calendarState.selectedDayKey || ymdKey(new Date()));
    });
    $("#editor-back").addEventListener("click", () => { showView("calendar"); renderCalendar(); });

    // Übungsdetail
    $("#detail-back").addEventListener("click", () => { renderWorkout(); showView("workout"); });
    $("#detail-swap").addEventListener("click", async () => {
      await openSwap(state.detailExIdx);
      showView("workout");
    });
    $("#cal-prev").addEventListener("click", () => {
      calendarState.month -= 1;
      if (calendarState.month < 0) { calendarState.month = 11; calendarState.year -= 1; }
      calendarState.selectedDayKey = null;
      renderCalendar();
    });
    $("#cal-next").addEventListener("click", () => {
      calendarState.month += 1;
      if (calendarState.month > 11) { calendarState.month = 0; calendarState.year += 1; }
      calendarState.selectedDayKey = null;
      renderCalendar();
    });

    $("#setting-name").addEventListener("input", (e) => {
      state.settings.name = e.target.value.trim().slice(0, 30);
      saveSettings();
    });
    $("#reset-data").addEventListener("click", async () => {
      const ok = await confirmSheet({
        title: "Alle Daten löschen?",
        message: "Verlauf und gespeicherte Gewichte werden unwiderruflich entfernt.",
        confirmLabel: "Löschen",
        cancelLabel: "Abbrechen",
        danger: true
      });
      if (ok) {
        storageRemove("history");
        storageRemove("lastWeights");
        storageRemove("backup.v1");
        await infoSheet({ title: "Daten gelöscht", message: "Verlauf und Gewichte sind zurückgesetzt." });
        renderHome();
      }
    });

    $("#export-data").addEventListener("click", exportToClipboard);
    $("#import-data").addEventListener("click", importFromClipboard);

    // Export-Fallback-Dialog schliessen
    $("#export-dialog-close").addEventListener("click", () => hideSheetDialog("#export-dialog"));
    $("#export-copy").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText($("#export-textarea").value); } catch {}
    });

    // Import-Fallback-Dialog
    $("#import-dialog-close").addEventListener("click", () => hideSheetDialog("#import-dialog"));
    $("#import-apply").addEventListener("click", async () => {
      const text = $("#import-textarea").value;
      hideSheetDialog("#import-dialog");
      await confirmAndImport(text);
    });

    $("#warmup-toggle").addEventListener("click", () => {
      $("#warmup-banner").classList.toggle("open");
    });

    // Aktiven Fortschrittspunkt beim Wischen/Scrollen nachführen (rAF-gedrosselt).
    const deck = $("#workout-deck");
    if (deck) {
      let raf = null;
      deck.addEventListener("scroll", () => {
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = null; updateActiveDot(); });
      }, { passive: true });
    }

    $("#timer-skip").addEventListener("click", stopTimer);
    $("#timer-plus").addEventListener("click", () => {
      if (state.timer) {
        state.timer.endAt += 15 * 1000;
        updateTimerDisplay();
      }
    });
    $("#timer-minus").addEventListener("click", () => {
      if (state.timer) {
        state.timer.endAt = Math.max(Date.now() + 1000, state.timer.endAt - 15 * 1000);
        updateTimerDisplay();
      }
    });
  }

  // ─── Service Worker ──────────────────────────────────
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").then(reg => {
        // Periodisch nach Update suchen, ohne den User zu stören.
        // Wenn ein neuer SW aktiv wird, sanft reloaden.
        let refreshing = false;
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          if (refreshing) return;
          refreshing = true;
          window.location.reload();
        });
        setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
      }).catch(() => {});
    });
  }

  // Bottom-Sheets an den sichtbaren Bereich (VisualViewport) binden, damit die
  // Suche die Trefferliste nicht verdeckt, wenn die Bildschirmtastatur offen ist.
  // Das Overlay wird exakt auf Höhe/Offset des VisualViewports gelegt (--vv-*),
  // sodass der Kartenboden immer direkt über der Tastatur sitzt – unabhängig
  // davon, ob iOS das Layout-Viewport mitverkleinert (standalone/PWA) oder nicht
  // (Safari). Kein doppelter Lift mehr wie bei der früheren --kb-Lösung.
  (function bindSheetsToVisualViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const apply = () => {
      root.style.setProperty("--vv-height", Math.round(vv.height) + "px");
      root.style.setProperty("--vv-top", Math.round(vv.offsetTop) + "px");
    };
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    apply();
  })();

  // ─── Initialisierung ─────────────────────────────────
  renderHome();
  setupEvents();

  // Unterbrochene Einheit wiederherstellen (Reload/Crash mitten im Training).
  // Plan bleibt unberührt — das ist die persistierte Durchführung von vorhin.
  // Liegt die letzte Aktivität an einem früheren Tag, NICHT einfach weiter-
  // machen: Home zeigen und fragen, ob es für jenen Tag gespeichert werden soll.
  (function restoreActiveSession() {
    const w = loadActiveSession();
    if (!w) return;
    state.workout = w;
    state.currentDay = w.day;
    if (isStaleWorkout(w)) {
      renderHome();
      showView("home");
      promptFinish({ reason: "stale" });
      return;
    }
    renderWorkout();
    showView("workout");
  })();

  // Die PWA bleibt auf dem Handy oft tagelang im Hintergrund offen. Kommt sie
  // an einem neuen Tag zurück nach vorn, gilt dieselbe Rückfrage.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (state.workout && isStaleWorkout(state.workout)) {
      renderHome();
      showView("home");
      promptFinish({ reason: "stale" });
    } else if (views.home.classList.contains("active")) {
      renderHome(); // „seit …"/Datum aktuell halten
    }
  });
})();
