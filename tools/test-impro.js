// Impro-Baukasten, Entfernen im Training, Bulgarian Split Squat.
// Server muss unter http://127.0.0.1:8765 laufen.
const { chromium, devices } = require("playwright");
const path = require("path");

const URL = "http://127.0.0.1:8765/index.html";
const OUT = path.join(__dirname, "screenshots");
let failed = 0;
const assert = (c, msg) => { console.log(`  ${c ? "ok" : "FAIL"} — ${msg}`); if (!c) failed++; };

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));

  await page.goto(URL, { waitUntil: "networkidle" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle" });

  // ── Katalog ──
  const meta = await page.evaluate(() => ({ e: EXERCISES.bss_rotation, mob: MOBILITY_ITEMS.some(m => m.id === "bss_rotation") }));
  assert(meta.e && meta.e.unilateral && meta.e.metric === "weight", "Split Squat: einseitig, mit Gewicht");
  assert(["Quadrizeps", "Gesäß", "Adduktoren", "Hüfte"].every(m => meta.e.muscles.includes(m)), "Split Squat: Muskelgruppen");
  assert(!meta.mob, "Split Squat NICHT in der Mobility-Liste");

  // ── Baukasten öffnen ──
  await page.click('[data-day="I"]');
  await page.waitForSelector("#view-impro.active");
  assert(await page.locator("#impro-start").isDisabled(), "Start ohne Auswahl gesperrt");
  const heads = await page.locator(".impro-region-title b").allTextContents();
  assert(["Beine & Po", "Brust", "Rücken", "Schultern", "Rumpf"].every(c => heads.includes(c)), `Regionen (${heads.join(" | ")})`);
  assert(await page.locator(".impro-region.open").count() === 1 && await page.locator('.impro-region.open[data-group="beine_po"]').count() === 1, "erste Region offen, nur eine");

  // Gruppe Rumpf hat Übungen
  await page.locator('.impro-region[data-group="rumpf"] .impro-region-head').click();
  assert(await page.locator(".impro-region.open").count() === 1, "nur eine Region gleichzeitig offen");
  const rumpf = await page.locator(".impro-pick .impro-main b").allTextContents();
  assert(rumpf.some(t => /Rotary Torso/.test(t)), "Rumpf zeigt Rotary Torso");
  assert(rumpf.length >= 3, `Rumpf hat Übungen (${rumpf.length})`);
  // Gruppe Beine & Po enthält den Split Squat
  await page.locator('.impro-region[data-group="beine_po"] .impro-region-head').click();
  const beine = await page.locator(".impro-pick .impro-main b").allTextContents();
  assert(beine.some(t => /Bulgarian Split Squat/.test(t)), "Beine & Po zeigt den Split Squat");

  // Suche geht über alle Regionen („Beine & Po" offen, Suche „halo" findet Schultern-Übung)
  await page.fill("#impro-query", "halo");
  const found = await page.locator(".impro-pick .impro-main b").allTextContents();
  assert(found.length === 1 && /Halo \(Kurzhantel\)/.test(found[0]), `Suche über alle Gruppen (${found.join(", ")})`);
  await page.fill("#impro-query", "zzzz");
  assert(await page.locator(".picker-empty").isVisible(), "leere Suche → Hinweis");
  await page.fill("#impro-query", "bulgar");
  await page.locator(".impro-pick", { hasText: "Bulgarian" }).click();
  await page.fill("#impro-query", "");
  await page.locator(".impro-pick", { hasText: "Beinpresse" }).first().click();
  await page.locator('.impro-region[data-group="beine_po"] .impro-next').click();   // „Weiter zu Brust"
  assert(await page.locator('.impro-region.open[data-group="brust"]').count() === 1, "„Weiter zu …“ öffnet die nächste Region");
  await page.locator('.impro-region[data-group="schultern"] .impro-region-head').click();
  await page.locator(".impro-pick", { hasText: "Halo (Kurzhantel)" }).first().click();
  assert(/3 Übungen/.test(await page.locator("#impro-start").textContent()), "3 gewählt (Start-Button zählt)");
  const halNum = await page.locator(".impro-pick.on", { hasText: "Halo (Kurzhantel)" }).locator(".impro-check i").textContent();
  assert(halNum.trim() === "3", `Nummer = Tipp-Reihenfolge (Halo ${halNum.trim()})`);
  const beineCount = await page.locator('.impro-region[data-group="beine_po"] .impro-region-count').textContent();
  assert(beineCount.trim() === "2", `Region zählt ihre Auswahl (${beineCount.trim()})`);
  const beineNames = await page.locator('.impro-region[data-group="beine_po"] .impro-region-title span').textContent();
  assert(/Bulgarian/.test(beineNames) && /Beinpresse/.test(beineNames), "eingeklappte Region zeigt gewählte Namen");
  // Abwählen und wieder wählen
  await page.locator('.impro-region[data-group="beine_po"] .impro-region-head').click();
  await page.locator(".impro-pick", { hasText: "Beinpresse" }).first().click();
  assert((await page.locator(".impro-pick.on").count()) === 1, "Abwählen per Antippen");
  await page.locator(".impro-pick", { hasText: "Beinpresse" }).first().click();
  assert(/3 Übungen/.test(await page.locator("#impro-start").textContent()), "Start-Button zeigt Anzahl");
  await page.screenshot({ path: path.join(OUT, "impro-builder.png") });

  await page.click("#impro-start");
  await page.waitForSelector("#view-workout.active");
  const ids = await page.evaluate(() => JSON.parse(localStorage.getItem("gym.v1.activeSession")).exercises.map(e => e.id));
  assert(JSON.stringify(ids) === JSON.stringify(["bss_rotation", "kettlebell_halo", "beinpresse"]), `Reihenfolge = Tipp-Reihenfolge, neu Angetipptes hinten (${ids.join(", ")})`);
  const ss = page.locator('.ex-card[data-ex-id="bss_rotation"]');
  assert(await ss.locator(".seg").count() === 1, "Split Squat: L/R-Umschalter (einseitig)");

  // ── Entfernen ohne abgehakte Sätze: sofort ──
  await page.locator('.ex-card[data-ex-id="beinpresse"] .ex-remove').click();
  await page.waitForTimeout(150);
  let now = await page.evaluate(() => JSON.parse(localStorage.getItem("gym.v1.activeSession")).exercises.map(e => e.id));
  assert(!now.includes("beinpresse") && now.length === 2, "Beinpresse entfernt");

  // ── Entfernen mit abgehaktem Satz: Nachfrage ──
  const halo = page.locator('.ex-card[data-ex-id="kettlebell_halo"]');
  await halo.locator('.set.active .val-input[data-field="weight"]').fill("8");
  await halo.locator(".set.active .set-go").click();
  await page.click("#timer-skip").catch(() => {});
  await halo.locator(".ex-remove").click();
  await page.waitForSelector("#sheet.visible");
  await page.click("#sheet-cancel");
  await page.waitForTimeout(250);
  now = await page.evaluate(() => JSON.parse(localStorage.getItem("gym.v1.activeSession")).exercises.map(e => e.id));
  assert(now.includes("kettlebell_halo"), "Abbrechen behält die Übung");

  // ── Hinzufügen im Training ──
  await page.evaluate(() => document.querySelector(".final-screen").scrollIntoView({ inline: "start" }));
  await page.locator(".final-screen .add-ex-btn").click();
  await page.waitForSelector("#picker.visible");
  await page.fill("#picker-search", "Butterfly").catch(() => {});
  await page.locator("#picker-list .picker-option", { hasText: "Butterfly" }).first().click();
  await page.waitForTimeout(150);
  now = await page.evaluate(() => JSON.parse(localStorage.getItem("gym.v1.activeSession")).exercises.map(e => e.id));
  assert(now[now.length - 1] === "butterfly", "Übung im Training ergänzt");

  // Speichern
  await page.click("#wk-finish");
  await page.click("#finish-save");
  await page.waitForSelector("#view-home.active");

  // ── Nächstes Mal: letzte Auswahl vorausgewählt ──
  await page.click('[data-day="I"]');
  await page.waitForSelector("#view-impro.active");
  const preTotal = await page.locator("#impro-start").textContent();
  const preBeine = await page.locator('.impro-region[data-group="beine_po"] .impro-region-count').textContent();
  assert(/3 Übungen/.test(preTotal) && preBeine.trim() === "2", `letzte Auswahl vorausgewählt (${preTotal.trim()}, Beine & Po ${preBeine.trim()})`);
  await page.click("#back-from-impro");
  await page.waitForSelector("#view-home.active");

  // ── Alte offene Impro-Einheit mit Platzhaltern läuft weiter ──
  await page.evaluate(() => {
    localStorage.setItem("gym.v1.activeSession", JSON.stringify({ day: "I", startedAt: Date.now(), lastActivityAt: Date.now(), impro: true,
      exercises: [{ placeholder: true, slotKey: "brust", region: "Brust", muscles: ["Brust"], spec: { sets: 3, repsLow: 10, repsHigh: 12, rest: 90 }, sets: [] }] }));
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("#view-workout.active, #view-home.active");
  if (await page.locator("#view-home.active").count()) await page.click("#active-resume");
  await page.waitForSelector("#view-workout.active");
  assert(await page.locator(".impro-choose").count() === 1, "alter Platzhalter-Slot wird weiter angezeigt");

  // ── Neues Training startet beim Warm-up, auch wenn vorher weitergewischt wurde ──
  await page.evaluate(() => document.querySelectorAll(".deck-screen")[1].scrollIntoView({ inline: "start" }));
  await page.waitForTimeout(300);
  await page.click("#wk-finish"); await page.click("#finish-discard"); await page.click("#sheet-confirm");
  await page.waitForSelector("#view-home.active");
  await page.click('[data-day="I"]');
  await page.waitForSelector("#view-impro.active");
  await page.click("#impro-start");
  await page.waitForSelector("#view-workout.active");
  await page.waitForTimeout(300);
  const startPos = await page.evaluate(() => document.querySelector("#workout-deck").scrollLeft);
  assert(startPos === 0, `Impro startet beim Warm-up (scrollLeft ${startPos})`);

  if (errors.length) { console.log("Fehler:", errors); failed++; }
  await browser.close();
  if (failed) { console.log(`\n✗ ${failed} Check(s) fehlgeschlagen.`); process.exit(1); }
  console.log("\n✓ Alle Impro-Checks bestanden.");
})();
