#!/usr/bin/env node
/**
 * repair-flight-sources.mjs
 *
 * One-off repair for daily rows already published in public/data-flights-{iata}.json.
 * Rows written by the FR24 step before source labelling existed have no `source`
 * field, and some Muscat rows kept their official label after FR24 overwrote the
 * counts. This script labels them in place, per row:
 *
 *   no source + flights[] + empty regions + corrected:true   → source "aerodatabox"
 *   no source + flights[] + empty regions (not corrected)    → source "fr24-schedule", provisional: true
 *   source "muscatairport.co.om" + corrected:true            → source "aerodatabox", regions {}
 *   source "muscatairport.co.om" (not corrected) + Σregions ≠ total
 *                                                            → total = Σregions, departures/arrivals = null
 *   anything else                                            → untouched
 *
 * The departures/arrivals split of a repaired Muscat row cannot be recovered
 * (the official fetcher counts each flight in exactly one region), hence null —
 * FlightChart already renders null values.
 *
 * Idempotent: a file that needs no change is not rewritten.
 *
 * Usage: node scripts/repair-flight-sources.mjs
 *
 * FLIGHTS_DATA_DIR overrides the data directory (default public/) — used by tests.
 */

import { readFileSync, writeFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.FLIGHTS_DATA_DIR || join(__dirname, "..", "public");

const IATA_CODES = ["dxb", "auh", "dwc", "mct", "doh", "tlv", "jed", "ruh", "ika"];

const MCT_OFFICIAL = "muscatairport.co.om";
const FR24_SCHEDULE = "fr24-schedule";
const AERODATABOX = "aerodatabox";

function isEmptyObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0;
}

function regionsSum(row) {
  if (row.regions === null || typeof row.regions !== "object" || Array.isArray(row.regions)) return null;
  const values = Object.values(row.regions);
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0);
}

/**
 * @returns {object|null} a patch to apply to the row, or null when the row needs no change
 */
function repairRow(row) {
  // Rows written by the FR24 step: no source, flights array, empty regions
  if (!row.source && Array.isArray(row.flights) && isEmptyObject(row.regions)) {
    if (row.corrected === true) {
      return { source: AERODATABOX };
    }
    return { source: FR24_SCHEDULE, provisional: true };
  }

  // Muscat official rows corrected from AeroDataBox kept their official label
  if (row.source === MCT_OFFICIAL && row.corrected === true) {
    return { source: AERODATABOX, regions: {} };
  }

  // Muscat official rows whose total was overwritten (regions still hold the
  // true per-region official counts). Only repair when regions carry data.
  if (row.source === MCT_OFFICIAL && row.corrected !== true) {
    const sum = regionsSum(row);
    if (sum !== null && sum !== row.total) {
      return { total: sum, departures: null, arrivals: null };
    }
  }

  return null;
}

function repairFile(iata) {
  const file = join(DATA_DIR, `data-flights-${iata}.json`);
  if (!existsSync(file)) {
    console.warn(`[${iata.toUpperCase()}] ${file} not found — skipping`);
    return { fileChanged: false, rowsChanged: 0, error: false };
  }

  let data;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.warn(`[${iata.toUpperCase()}] Could not parse ${file}: ${e.message}`);
    return { fileChanged: false, error: true };
  }

  if (!Array.isArray(data.daily)) {
    console.warn(`[${iata.toUpperCase()}] No daily array — skipping`);
    return { fileChanged: false, rowsChanged: 0, error: true };
  }

  let rowsChanged = 0;
  for (let i = 0; i < data.daily.length; i++) {
    const patch = repairRow(data.daily[i]);
    if (patch) {
      data.daily[i] = { ...data.daily[i], ...patch };
      rowsChanged++;
    }
  }

  if (rowsChanged === 0) {
    console.log(`[${iata.toUpperCase()}] OK — no changes needed`);
    return { fileChanged: false, rowsChanged, error: false };
  }

  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  console.log(`[${iata.toUpperCase()}] Repaired ${rowsChanged} row(s)`);
  return { fileChanged: true, rowsChanged, error: false };
}

function main() {
  console.log(`\n=== Repairing flight row sources in ${DATA_DIR} ===\n`);

  const totals = { filesChanged: 0, rowsChanged: 0, errors: 0 };
  for (const iata of IATA_CODES) {
    const r = repairFile(iata);
    if (r.error) totals.errors++;
    if (r.fileChanged) totals.filesChanged++;
    totals.rowsChanged += r.rowsChanged;
  }

  console.log(
    `\n=== Done. ${totals.rowsChanged} row(s) repaired across ${totals.filesChanged} file(s), ${totals.errors} error(s) ===\n`
  );
  if (totals.errors > 0) process.exit(1);
}

main();
