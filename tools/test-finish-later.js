// Test: Schema-Migration v1→v2 + Training beenden/nachträglich zuordnen (Schritt 0+1).
//   1. Migration: Backup der Rohdaten, IDs ergänzt, nichts verloren, keine 100er-Kappung
//   2. Liegengebliebenes Training (vor 2 Tagen) → Rückfrage → wird für JENEN Tag gespeichert
//   3. Kopf-Button „Beenden" → Datum heute; Datum im Dialog änderbar (gestern)
//   4. Zurück = pausieren; neues Training starten fragt erst nach
//   5. Editor behält Marker/Warm-up/Startzeit, lädt nur abgehakte Sätze
//   6. Leerer vergangener Kalendertag → Training nachtragen
//   7. Import eines v1-Exports ergänzt IDs
const { chromium, devices } = require("playwright");
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let p = decodeURIComponent(req.url.split("?")[0]);
      if (p === "/") p = "/index.html";
      const file = path.join(ROOT, p);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}
const assert = (cond, msg) => { if (!cond) throw new Error("FAIL: " + msg); console.log("  ok — " + msg); };
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n, h = 18) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(h, 0, 0, 0); return d; };

// v1-Session wie aus der alten App (ohne id).
const v1Session = (date, extra = {}) => ({
  day: "A", date: date.toISOString(), warmup: { mode: "mobility" }, flags: [],
  exercises: [{ id: "beinpresse", sets: [{ done: true, weight: 80, reps: 10 }, { done: true, weight: 80, reps: 10 }] }],
  ...extra
});

(async () => {
  const server = await startServer();
  const URL = `http://127.0.0.1:${server.address().port}/index.html`;
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices["iPhone 13"] });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      get: () => ({ register: () => Promise.reject(new Error("sw disabled in test")), addEventListener() {} })
    });
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("[pageerror] " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("[console.error] " + m.text()); });
  const ls = (k) => page.evaluate((k) => localStorage.getItem(k), k);
  const history = async () => JSON.parse((await ls("gym.v1.history")) || "[]");
  const seed = (data) => page.evaluate((data) => {
    localStorage.clear();
    for (const [k, v] of Object.entries(data)) localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }, data);

  try {
    await page.goto(URL, { waitUntil: "networkidle" });

    // ── 1. Migration ──────────────────────────────────────
    console.log("1. Migration v1 → v2");
    const many = Array.from({ length: 120 }, (_, i) => v1Session(daysAgo(300 - i * 2)));
    const flagged = v1Session(daysAgo(3), { flags: ["periode"], warmup: { mode: "cardio", cardio: { kind: "rudern", distance: 1500, minutes: 7 } } });
    const v1History = [...many, flagged];
    const v1Raw = JSON.stringify(v1History);
    await seed({ "gym.v1.history": v1Raw, "gym.v1.lastWeights": { beinpresse: 80, altuebung: 42 } });
    await page.goto(URL, { waitUntil: "networkidle" });
    assert(await ls("gym.v1.schema") === "2", "Schema-Version 2 gesetzt");
    const backup = JSON.parse(await ls("gym.v1.backup.v1"));
    assert(backup.history === v1Raw, "Backup enthält die Rohdaten 1:1");
    let h = await history();
    assert(h.length === 121, `alle 121 Trainings erhalten (keine 100er-Kappung) → ${h.length}`);
    assert(h.every(s => typeof s.id === "string" && s.id.length > 4), "jede Session hat eine ID");
    assert(new Set(h.map(s => s.id)).size === 121, "IDs sind eindeutig");
    const stripId = (arr) => arr.map(({ id, ...rest }) => rest);
    assert(JSON.stringify(stripId(h)) === v1Raw, "Inhalt ohne ID unverändert");
    const idsFirst = h.map(s => s.id).join();
    await page.goto(URL, { waitUntil: "networkidle" });
    assert((await history()).map(s => s.id).join() === idsFirst, "IDs bleiben über Reload stabil");

    // ── 2. Liegengebliebenes Training von vor 2 Tagen ─────
    console.log("2. Liegengebliebenes Training");
    const twoAgo = daysAgo(2, 18);
    await page.evaluate(() => {
      // Training starten, 1 Satz abhaken, dann Zeitstempel künstlich zurückdatieren.
      document.querySelector('[data-day="A"]').click();
    });
    await page.waitForSelector("#view-workout.active");
    await page.click(".set.active .set-go");
    await page.evaluate((t) => {
      const w = JSON.parse(localStorage.getItem("gym.v1.activeSession"));
      w.startedAt = t; w.lastActivityAt = t + 30 * 60 * 1000;
      localStorage.setItem("gym.v1.activeSession", JSON.stringify(w));
    }, twoAgo.getTime());
    const countBefore = (await history()).length;
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForSelector("#finish-sheet.visible");
    assert(await page.isVisible("#view-home.active"), "App öffnet NICHT direkt das alte Training");
    assert((await page.textContent("#finish-title")).includes("Offenes Training"), "Rückfrage: 'Offenes Training vom …'");
    assert(await page.inputValue("#finish-date") === ymd(twoAgo), `Datum vorausgefüllt mit ${ymd(twoAgo)}`);
    assert(!(await page.textContent("#finish-save")).includes("heute"), `Button: "${await page.textContent("#finish-save")}"`);
    await page.click("#finish-save");
    await page.waitForSelector("#view-home.active");
    h = await history();
    assert(h.length === countBefore + 1, "genau ein neues Training");
    const saved = h.find(s => s.startedAt && ymd(new Date(s.date)) === ymd(twoAgo));
    assert(!!saved, "Training liegt am Tag vor 2 Tagen (nicht heute)");
    assert(saved.date === twoAgo.toISOString(), "Zeitpunkt = Startzeit jenes Tages");
    assert(!h.some(s => ymd(new Date(s.date)) === ymd(new Date())), "heute KEIN Eintrag");
    assert(await ls("gym.v1.activeSession") === null, "activeSession aufgeräumt");
    const sorted = h.every((s, i) => i === 0 || new Date(h[i - 1].date) <= new Date(s.date));
    assert(sorted, "Verlauf chronologisch sortiert");
    await page.waitForTimeout(2600); // Summary-Overlay abwarten

    // ── 3. Kopf-Button „Beenden" + Datum ändern ───────────
    console.log("3. Beenden über Kopf-Button");
    await page.click('[data-day="A"]');
    await page.waitForSelector("#view-workout.active");
    assert(await page.isVisible("#wk-finish"), "Beenden-Button im Kopf sichtbar");
    await page.click(".set.active .set-go");
    await page.click("#timer-skip").catch(() => {});
    await page.click("#wk-finish");
    await page.waitForSelector("#finish-sheet.visible");
    assert(await page.inputValue("#finish-date") === ymd(new Date()), "Datum = heute");
    assert((await page.textContent("#finish-save")).includes("heute"), "Button 'Speichern für heute'");
    // „Weiter trainieren" → zurück ins Training, nichts gespeichert
    const c3 = (await history()).length;
    await page.click("#finish-continue");
    await page.waitForSelector("#view-workout.active");
    assert((await history()).length === c3, "Weiter trainieren speichert nichts");
    // Jetzt für gestern speichern
    await page.click("#wk-finish");
    await page.waitForSelector("#finish-sheet.visible");
    await page.fill("#finish-date", ymd(daysAgo(1)));
    assert((await page.textContent("#finish-save")).includes("gestern"), "Button folgt dem Datum ('gestern')");
    await page.click("#finish-save");
    await page.waitForSelector("#session-summary:not(.hidden)");
    assert((await page.textContent("#session-summary-title")).includes("Gestern"), "Summary nennt den Tag");
    await page.waitForSelector("#view-home.active");
    h = await history();
    assert(h.some(s => ymd(new Date(s.date)) === ymd(daysAgo(1))), "Training liegt auf gestern");

    // ── 4. Zurück = pausieren; Start fragt nach ───────────
    console.log("4. Pausieren");
    await page.click('[data-day="A"]');
    await page.waitForSelector("#view-workout.active");
    await page.click(".set.active .set-go");
    await page.click("#timer-skip").catch(() => {});
    await page.click("#back-home");
    await page.waitForSelector("#view-home.active");
    assert(await page.isVisible(".active-card"), "Home: 'Training läuft'-Karte");
    await page.click('.day-card[data-day="B"]');
    await page.waitForSelector("#finish-sheet.visible");
    assert((await page.textContent("#finish-title")).includes("läuft noch"), "Start eines neuen Trainings fragt erst nach");
    await page.click("#finish-continue");
    await page.waitForSelector("#view-workout.active");
    assert((await page.textContent("#workout-title")) !== "Aufrichtung", "altes Training läuft weiter");
    await page.click("#back-home");
    await page.click('.day-card[data-day="B"]');
    await page.waitForSelector("#finish-sheet.visible");
    await page.click("#finish-discard");
    await page.click("#sheet-confirm");
    await page.waitForSelector("#view-workout.active");
    assert((await page.textContent("#workout-title")) === "Aufrichtung", "nach Verwerfen startet das neue Training");
    await page.click("#back-home");
    await page.click("#active-finish");
    await page.click("#finish-discard");
    await page.click("#sheet-confirm");
    await page.waitForSelector("#home-active:empty", { state: "attached" });

    // ── 5. Editor erhält Marker/Warm-up, nur abgehakte Sätze ──
    console.log("5. Editor");
    const target = h.find(s => s.flags && s.flags.includes("periode"));
    // nicht abgehakten Satz ergänzen, um das Laden zu prüfen
    await page.evaluate((id) => {
      const h = JSON.parse(localStorage.getItem("gym.v1.history"));
      const s = h.find(x => x.id === id);
      s.exercises[0].sets.push({ done: false, weight: 999, reps: 10 });
      localStorage.setItem("gym.v1.history", JSON.stringify(h));
    }, target.id);
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.click("#open-calendar");
    const td = new Date(target.date);
    for (let i = 0; i < 3 && !(await page.$(`.calendar-day[data-day-key="${ymd(td)}"]`)); i++) await page.click("#cal-prev");
    await page.click(`.calendar-day[data-day-key="${ymd(td)}"]`);
    await page.click(`.calendar-session-edit[data-edit-id="${target.id}"]`);
    await page.waitForSelector("#view-session-editor.active");
    assert(await page.$$eval(".editor-set", els => els.length) === 2, "Editor lädt nur die 2 abgehakten Sätze");
    assert(await page.$('.editor-plan-chip[data-flag="periode"].on') !== null, "Marker 'Periode' sichtbar/aktiv");
    await page.click('.editor-plan-chip[data-flag="krank"]');
    await page.click("#editor-save");
    await page.waitForSelector("#view-calendar.active");
    const after = (await history()).find(s => s.id === target.id);
    assert(!!after, "gleiche ID nach Bearbeiten");
    assert(after.flags.includes("periode") && after.flags.includes("krank"), "Marker erhalten + ergänzt");
    assert(after.warmup && after.warmup.mode === "cardio" && after.warmup.cardio.distance === 1500, "Cardio-Warm-up erhalten");
    assert(after.date === target.date, "Datum/Uhrzeit unverändert");
    assert(!after.exercises[0].sets.some(s => s.weight === 999), "nicht abgehakter Satz nicht als erledigt übernommen");

    // ── 6. Leerer vergangener Tag → nachtragen ────────────
    console.log("6. Leerer Tag");
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.click("#open-calendar");
    const empties = await page.$$eval(".calendar-day.pickable:not(.has-workout)", els => els.map(e => e.dataset.dayKey));
    if (empties.length) {
      const k = empties[0];
      await page.click(`.calendar-day[data-day-key="${k}"]`);
      assert((await page.textContent("#cal-detail")).includes("Kein Training"), "leerer Tag zeigt 'Kein Training'");
      await page.click("[data-add-day]");
      await page.waitForSelector("#view-session-editor.active");
      assert(await page.inputValue("#editor-date") === k, `Editor mit Datum ${k}`);
    } else {
      console.log("  (übersprungen: kein leerer Tag im aktuellen Monat)");
    }
    assert(await page.$(".calendar-day.future.pickable") === null, "Zukunftstage nicht antippbar");

    // ── 7. Import eines v1-Exports ────────────────────────
    console.log("7. Import v1");
    const exportV1 = JSON.stringify({ version: 1, history: [v1Session(daysAgo(5))], lastWeights: { beinpresse: 80 } });
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.click("#open-settings");
    await page.evaluate(() => { navigator.clipboard.readText = () => Promise.reject(new Error("no")); });
    await page.click("#import-data");
    await page.fill("#import-textarea", exportV1);
    await page.click("#import-apply");
    await page.click("#sheet-confirm");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(300);
    h = await history();
    assert(h.length === 1 && typeof h[0].id === "string", "v1-Import übernommen, ID ergänzt");

    if (errors.length) throw new Error("Konsolen-/Page-Fehler:\n" + errors.join("\n"));
    console.log("\n✓ Alle Checks für Migration + Beenden bestanden.");
  } catch (e) {
    console.error("\n✗ " + e.message);
    if (errors.length) console.error(errors.join("\n"));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
