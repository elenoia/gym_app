/**
 * Trainingsplan-Definition
 * Drei Tage (A, B, C) — jeder mit Übungs-IDs, Satzzahl, Wiederholungsbereich.
 * Die Übungs-IDs verweisen auf EXERCISES in exercises.js.
 */

// Warm-up-Katalog. Nichts ist vorausgewählt: pro Einheit wählt man optional
// ein Cardio-Gerät und/oder beliebige Mobility-Übungen. Eigene Mobility-
// Übungen kommen aus localStorage (gym.v1.customMobility) dazu.
// Die ersten fünf IDs entsprechen der früheren festen Liste (gleiche Reihenfolge).
const CARDIO_KINDS = [
  { key: "crossover", label: "Crossover", unit: "km", hint: "Crosstrainer mit seitlicher Bewegung" },
  { key: "laufband",  label: "Laufband",  unit: "km" },
  { key: "rudern",    label: "Rudern",    unit: "m" }
];

const MOBILITY_ITEMS = [
  { id: "cat_cow",           label: "Cat-Cow",                     dose: "10 Wdh." },
  { id: "thoracic_rotation", label: "Thoracic Rotation",           dose: "8 pro Seite" },
  { id: "hip_flexor",        label: "Hüftbeuger-Dehnung",          dose: "30 s pro Seite" },
  { id: "glute_bridge",      label: "Glute Bridge",                dose: "15 Wdh." },
  { id: "band_pull_apart",   label: "Band Pull-Apart",             dose: "15 Wdh." },
  { id: "worlds_greatest",   label: "World's Greatest Stretch",    dose: "5 pro Seite" },
  { id: "hip_90_90",         label: "90/90 Hüftrotation",          dose: "8 pro Seite" },
  { id: "hip_circles",       label: "Hüftkreisen",                 dose: "10 pro Richtung" },
  { id: "ankle_rocks",       label: "Sprunggelenk-Mobilisation",   dose: "10 pro Seite" },
  { id: "thread_needle",     label: "Thread the Needle",           dose: "8 pro Seite" },
  { id: "arm_circles",       label: "Armkreisen",                  dose: "15 pro Richtung" },
  { id: "dead_bug",          label: "Dead Bug",                    dose: "10 pro Seite" },
  { id: "bird_dog",          label: "Bird Dog",                    dose: "8 pro Seite" },
  { id: "bss_rotation",      label: "Bulgarian Split Squat mit Rotation & Hip Shift", dose: "5 pro Seite" }
];

const PLAN = {
  A: {
    title: "Aufbau",
    subtitle: "Beine, Brust, Rücken",
    exercises: [
      { id: "beinpresse",       sets: 3, repsLow: 10, repsHigh: 12, rest: 90 },
      { id: "bankdruecken",     sets: 3, repsLow: 8,  repsHigh: 10, rest: 90 },
      { id: "kabelrudern",      sets: 3, repsLow: 10, repsHigh: 12, rest: 90  },
      { id: "rueckenstrecker",  sets: 3, repsLow: 10, repsHigh: 12, rest: 90  },
      { id: "face_pulls",       sets: 3, repsLow: 12, repsHigh: 15, rest: 60  },
      { id: "bauchmaschine",    sets: 3, repsLow: 10, repsHigh: 12, rest: 60  }
    ]
  },
  B: {
    title: "Aufrichtung",
    subtitle: "Gesäß, Schulter, Arme",
    exercises: [
      { id: "hip_thrust",       sets: 3, repsLow: 8,  repsHigh: 10, rest: 90 },
      { id: "beinstrecker",     sets: 3, repsLow: 10, repsHigh: 12, rest: 90  },
      { id: "latzug_breit",     sets: 3, repsLow: 10, repsHigh: 12, rest: 90  },
      { id: "schulterdruecken", sets: 3, repsLow: 8,  repsHigh: 10, rest: 90 },
      { id: "butterfly",        sets: 3, repsLow: 10, repsHigh: 12, rest: 90  },
      { id: "bizeps_curls",     sets: 2, repsLow: 10, repsHigh: 12, rest: 60  },
      { id: "trizeps_kabel",    sets: 2, repsLow: 10, repsHigh: 12, rest: 60  }
    ]
  },
  // Impro-Tag: keine festen Übungen. Vor dem Start werden im Baukasten Übungen
  // gewählt; `regions` sind die Muskelgruppen-Chips (Filter über muscles-Metadaten).
  // Die letzte Auswahl wird als Vorschlag gemerkt (Key improLast).
  // `sets`/`repsLow`/`repsHigh`/`rest` sind die Defaults für jede gewählte Übung.
  I: {
    title: "Impro",
    subtitle: "Nach Muskelgruppen",
    impro: true,
    sets: 3, repsLow: 10, repsHigh: 12, rest: 90,
    regions: [
      { key: "beine_po",  label: "Beine & Po", muscles: ["Quadrizeps", "Gesäß", "Hamstrings", "Hüfte", "Adduktoren"] },
      { key: "brust",     label: "Brust",      muscles: ["Brust"] },
      { key: "ruecken",   label: "Rücken",     muscles: ["Latissimus", "Oberer Rücken", "Unterer Rücken", "Rhomboiden"] },
      { key: "schultern", label: "Schultern",  muscles: ["Schultern", "Hintere Schulter", "Trapez"] },
      { key: "rumpf",     label: "Rumpf",      muscles: ["Bauch", "Core", "Rumpf"] }
    ]
  },
  // Zweiter, paralleler Plan nur mit Maschinen-Übungen — für Tage
  // ohne Lust auf freie Gewichte. Ganzkörper-Variante, alle Übungen
  // haben equipment === "Maschine".
  M: {
    title: "Maschinen",
    subtitle: "Nur Geräte",
    exercises: [
      { id: "beinpresse",      sets: 3, repsLow: 10, repsHigh: 12, rest: 90 },
      { id: "abduktoren",      sets: 3, repsLow: 12, repsHigh: 15, rest: 60 },
      { id: "schraege_chestpress", sets: 3, repsLow: 10, repsHigh: 12, rest: 90 },
      { id: "rudern_maschine", sets: 3, repsLow: 10, repsHigh: 12, rest: 90 },
      { id: "schulterpresse",  sets: 3, repsLow: 10, repsHigh: 12, rest: 90 },
      { id: "reverse_fly",     sets: 3, repsLow: 12, repsHigh: 15, rest: 60 },
      { id: "bauchmaschine",   sets: 3, repsLow: 12, repsHigh: 15, rest: 60 }
    ]
  }
};

// Plan-Badge-Icons im flachen Linienstil (Tabler-Glyphen, MIT, nachgezeichnet
// als Inline-SVG). In currentColor → erben die Akzentfarbe vom Container.
// Positionsbezogen (mascotFor): 0=Aufbau (Hantel), 1=Aufrichtung (Dehnen),
// 2=Impro (Shuffle), 3=Maschinen (Zahnrad).
const MASCOTS = {
  // A — Hantel / Langhantel (ti-barbell)
  A: `<svg viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2 12h1"/>
    <path d="M6 8h-2a1 1 0 0 0 -1 1v6a1 1 0 0 0 1 1h2"/>
    <path d="M6 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1"/>
    <path d="M9 12h6"/>
    <path d="M15 7v10a1 1 0 0 0 1 1h1a1 1 0 0 0 1 -1v-10a1 1 0 0 0 -1 -1h-1a1 1 0 0 0 -1 1"/>
    <path d="M18 8h2a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-2"/>
    <path d="M22 12h-1"/>
  </g></svg>`,
  // B — Dehnen / Mobility (ti-stretching)
  B: `<svg viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M15 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>
    <path d="M5 20l5 -.5l1 -2"/>
    <path d="M18 20v-5h-5.5l2.5 -6.5l-5.5 1l1.5 2"/>
  </g></svg>`,
  // C — Wechsel / Mischen (ti-arrows-shuffle)
  C: `<svg viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M18 4l3 3l-3 3"/>
    <path d="M18 20l3 -3l-3 -3"/>
    <path d="M3 7h3a5 5 0 0 1 5 5a5 5 0 0 0 5 5h5"/>
    <path d="M21 7h-5a4.978 4.978 0 0 0 -3 1m-4 8a4.984 4.984 0 0 1 -3 1h-3"/>
  </g></svg>`,
  // D — Zahnrad / Gerät (ti-settings-2)
  D: `<svg viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d="M19.875 6.27a2.225 2.225 0 0 1 1.125 1.948v7.284c0 .809 -.443 1.555 -1.158 1.948l-6.75 4.27a2.269 2.269 0 0 1 -2.184 0l-6.75 -4.27a2.225 2.225 0 0 1 -1.158 -1.948v-7.285c0 -.809 .443 -1.554 1.158 -1.947l6.75 -3.98a2.33 2.33 0 0 1 2.25 0l6.75 3.98h-.033"/>
    <path d="M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/>
  </g></svg>`
};
