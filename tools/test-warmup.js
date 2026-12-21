// Test: Warm-up (Schritt 2) — Cardio optional (Crossover/Laufband/Rudern),
// Mobility optional inkl. eigener Übungen, neutrale Begrüßung.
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
  const active = async () => JSON.parse(await ls("gym.v1.activeSession"));

  try {
    await page.goto(URL, { waitUntil: "networkidle" });
    console.log("1. Begrüßung");
    const g = await page.textContent("#greeting");
    assert(!/Elena/.test(g), `kein fester Name ("${g}")`);
    await page.click("#open-settings");
    await page.fill("#setting-name", "Lisa");
    await page.click("#back-from-settings");
    assert((await page.textContent("#greeting")).includes(", Lisa!"), "Name aus Einstellungen in Begrüßung");

    console.log("2. Warm-up: nichts vorausgewählt");
    await page.click('[data-day="A"]');
    await page.waitForSelector("#view-workout.active");
    assert(await page.$$eval(".wu-cardio button.on", els => els.length) === 0, "kein Cardio vorausgewählt");
    assert(await page.$$eval(".wu-cardio button", els => els.map(e => e.textContent.trim()).join("|")) === "Crossover|Laufband|Rudern", "Cardio-Optionen Crossover/Laufband/Rudern");
    assert(await page.$$eval(".warmup-item.done", els => els.length) === 0, "keine Mobility vorausgewählt");
    assert(await page.$$eval(".warmup-item", els => els.length) === 0, "Mobility-Liste anfangs eingeklappt");
    await page.click(".wu-mob-toggle");
    assert(await page.$$eval(".warmup-item", els => els.length) >= 13, "erweiterte Mobility-Liste (ausgeklappt)");
    assert(await page.$$eval('.warmup-item[data-mob="bss_rotation"]', els => els.length) === 0, "Split Squat nicht in Mobility");
    assert((await page.textContent("#warmup-meta")).trim() === "optional", "Banner: optional");

    console.log("3. Crossover eintragen");
    await page.click('.wu-cardio button[data-kind="crossover"]');
    assert((await page.textContent(".cardio-fields")).includes("km"), "Crossover in km");
    await page.fill('[data-cardio="distance"]', "1,2");
    await page.fill('[data-cardio="minutes"]', "8");
    assert((await page.textContent("#warmup-meta")).includes("Crossover · 1,2 km · 8 min"), `Meta: ${await page.textContent("#warmup-meta")}`);
    await page.click('.wu-cardio button[data-kind="rudern"]');
    assert((await page.textContent(".cardio-fields")).includes("m"), "Wechsel auf Rudern (m), Werte bleiben");
    await page.click('.wu-cardio button[data-kind="rudern"]');
    assert(await page.$(".cardio-fields") === null, "erneut antippen hebt Cardio auf");
    await page.click('.wu-cardio button[data-kind="crossover"]');
    await page.fill('[data-cardio="distance"]', "1,2");
    await page.fill('[data-cardio="minutes"]', "8");

    console.log("4. Mobility + eigene Übung");
    await page.click('.warmup-item[data-mob="worlds_greatest"]');
    await page.click('.warmup-item[data-mob="cat_cow"]');
    await page.fill("#wu-add-input", "Schulter-Rollen");
    await page.press("#wu-add-input", "Enter");
    await page.waitForFunction(() => [...document.querySelectorAll(".warmup-item.done")].some(e => e.textContent.includes("Schulter-Rollen")));
    assert(true, "eigene Übung erscheint und ist abgehakt");
    const custom = JSON.parse(await ls("gym.v1.customMobility"));
    assert(custom.length === 1 && custom[0].label === "Schulter-Rollen", "eigene Übung dauerhaft gespeichert");
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForSelector("#view-workout.active");
    assert(await page.$$eval(".warmup-item.done", els => els.length) === 3, "Auswahl übersteht Reload");
    assert((await page.inputValue('[data-cardio="distance"]')) === "1,2", "Cardio-Werte überstehen Reload");

    console.log("5. Beenden → Verlauf");
    await page.click(".set.active .set-go");
    await page.click("#timer-skip").catch(() => {});
    await page.click("#wk-finish");
    await page.click("#finish-save");
    await page.waitForSelector("#view-home.active");
    const h = JSON.parse(await ls("gym.v1.history"));
    const wu = h[h.length - 1].warmup;
    assert(wu.v === 2 && wu.cardio.kind === "crossover" && wu.cardio.distance === 1.2 && wu.cardio.minutes === 8, "Cardio gespeichert");
    assert(wu.mobility.map(m => m.label).join("|") === "World's Greatest Stretch|Cat-Cow|Schulter-Rollen", "Mobility mit Namen gespeichert");
    await page.click("#open-calendar");
    await page.click(".calendar-day.today");
    const line = await page.textContent(".calendar-session-warmup");
    assert(line.includes("Crossover · 1,2 km · 8 min") && line.includes("Schulter-Rollen"), `Kalender: ${line}`);

    console.log("6. Neue Einheit: wieder nichts vorausgewählt, eigene Übung verfügbar");
    await page.click("#back-from-calendar");
    await page.click('[data-day="A"]');
    await page.waitForSelector("#view-workout.active");
    assert(await page.$$eval(".warmup-item.done", els => els.length) === 0, "nichts abgehakt");
    assert(await page.$$eval(".wu-cardio button.on", els => els.length) === 0, "kein Cardio");
    if (!(await page.$(".wu-mob-toggle.open"))) await page.click(".wu-mob-toggle");
    assert((await page.textContent(".wu-list")).includes("Schulter-Rollen"), "eigene Übung in der Liste");

    console.log("7. Alte aktive Session (altes Warm-up-Format)");
    await page.evaluate(() => {
      const w = JSON.parse(localStorage.getItem("gym.v1.activeSession"));
      w.warmup = { mode: "cardio", cardio: { kind: "laufband", distance: 2, minutes: 15 } };
      w.warmupDone = [true, false, true, false, false];
      localStorage.setItem("gym.v1.activeSession", JSON.stringify(w));
    });
    await page.goto(URL, { waitUntil: "networkidle" });
    await page.waitForSelector("#view-workout.active");
    const a = await active();
    assert(a.warmup.v === 2 && a.warmup.cardio.kind === "laufband" && a.warmup.mobility.join() === "cat_cow,hip_flexor", "altes Format umgerechnet");
    assert(!("warmupDone" in a), "warmupDone entfernt");

    if (errors.length) throw new Error("Konsolen-/Page-Fehler:\n" + errors.join("\n"));
    console.log("\n✓ Alle Warm-up-Checks bestanden.");
  } catch (e) {
    console.error("\n✗ " + e.message);
    if (errors.length) console.error(errors.join("\n"));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
