#!/usr/bin/env node
/**
 * Fetch TODAY's live flight counts from Flightradar24 for UAE + regional airports.
 * Merges todayArrivals/todayDepartures/todayTotal/todayFetched into each
 * public/data-flights-{code}.json without overwriting status fields.
 *
 * Usage: node scripts/fetch-flights-fr24.js
 *
 * FLIGHTS_DATA_DIR overrides the data directory (default public/) — used by tests.
 */

import { readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.FLIGHTS_DATA_DIR || join(__dirname, "..", "public");

const AIRPORTS = [
  { iata: "DXB", name: "Dubai International (DXB)" },
  { iata: "AUH", name: "Abu Dhabi Intl (AUH)" },
  { iata: "DWC", name: "Al Maktoum Intl (DWC)" },
  { iata: "MCT", name: "Muscat Intl (MCT)" },
  { iata: "DOH", name: "Hamad Intl (DOH)" },
  { iata: "TLV", name: "Ben Gurion Intl (TLV)" },
];

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPage(airportCode, mode, timestamp, page = 1) {
  const url =
    `https://api.flightradar24.com/common/v1/airport.json` +
    `?code=${airportCode}` +
    `&plugin[]=schedule` +
    `&plugin-setting[schedule][mode]=${mode}` +
    `&plugin-setting[schedule][timestamp]=${timestamp}` +
    `&page=${page}` +
    `&limit=100`;

  let res;
  try {
    res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FlightTracker/1.0)",
        Accept: "application/json",
      },
    });
  } catch (e) {
    console.warn(`  FR24 ${mode} ${airportCode} p${page}: network error — ${e.message}`);
    return null;
  }

  if (!res.ok) {
    console.warn(`  FR24 ${mode} ${airportCode} p${page}: HTTP ${res.status}`);
    return null;
  }

  try {
    return await res.json();
  } catch (e) {
    console.warn(`  FR24 ${mode} ${airportCode} p${page}: invalid JSON — ${e.message}`);
    return null;
  }
}

/**
 * Count scheduled flights for one airport + mode.
 * Returns null when page 1 fails (HTTP/network/JSON) or the schedule
 * section is missing — the caller must then skip the airport entirely,
 * because a partial count would be stored as if it were a full day.
 */
async function countFlights(airportCode, mode) {
  const timestamp = Math.floor(Date.now() / 1000);
  const first = await fetchPage(airportCode, mode, timestamp, 1);
  if (!first) return null;

  const section =
    first.result?.response?.airport?.pluginData?.schedule?.[mode];
  if (!section) return null;

  const totalItems = section.item?.total ?? section.data?.length ?? 0;
  const totalPages = Math.min(section.page?.total ?? 1, 5); // cap at 5

  let count = section.data?.length ?? 0;

  for (let page = 2; page <= totalPages; page++) {
    await delay(300);
    const data = await fetchPage(airportCode, mode, timestamp, page);
    if (!data) break;
    const s = data.result?.response?.airport?.pluginData?.schedule?.[mode];
    if (!s?.data?.length) break;
    count += s.data.length;
  }

  // Prefer the API's total count if it's larger (covers pages we didn't fetch)
  return Math.max(count, totalItems);
}

async function processAirport(airport) {
  const dataFile = join(
    DATA_DIR,
    `data-flights-${airport.iata.toLowerCase()}.json`
  );

  let existing = {};
  try {
    existing = JSON.parse(readFileSync(dataFile, "utf8"));
  } catch {
    existing = { airportName: airport.name };
  }

  console.log(`[${airport.iata}] Fetching arrivals...`);
  const arrivals = await countFlights(airport.iata, "arrivals");
  await delay(300);

  console.log(`[${airport.iata}] Fetching departures...`);
  const departures = await countFlights(airport.iata, "departures");

  if (arrivals === null || departures === null) {
    console.warn(
      `[${airport.iata}] Failed to fetch ${arrivals === null ? "arrivals" : "departures"} — leaving ${dataFile} untouched`
    );
    return false;
  }

  const total = arrivals + departures;
  console.log(
    `[${airport.iata}] arrivals=${arrivals} departures=${departures} total=${total}`
  );

  // Merge — preserve existing status fields, update only today* fields
  existing.todayArrivals = arrivals;
  existing.todayDepartures = departures;
  existing.todayTotal = total;
  existing.todayFetched = new Date().toISOString();

  // Also append today's result into the daily history array.
  // Rows are provisional schedule counts: label them so consumers only
  // show percentages from verified (sourced, non-provisional) rows.
  const todayDate = new Date().toISOString().slice(0, 10);
  if (!existing.daily) existing.daily = [];
  const existingDayIdx = existing.daily.findIndex((d) => d.date === todayDate);
  if (existingDayIdx === -1) {
    existing.daily.push({
      date: todayDate,
      departures,
      arrivals,
      total,
      regions: {},
      flights: [],
      source: "fr24-schedule",
      provisional: true,
    });
    existing.daily.sort((a, b) => a.date.localeCompare(b.date));
    console.log(`[${airport.iata}] Appended daily entry for ${todayDate}`);
  } else {
    const row = existing.daily[existingDayIdx];
    if (!row.source || row.source === "fr24-schedule") {
      existing.daily[existingDayIdx] = {
        ...row,
        departures,
        arrivals,
        total,
        source: "fr24-schedule",
        provisional: true,
      };
      console.log(`[${airport.iata}] Updated daily entry for ${todayDate}`);
    } else {
      console.log(
        `[${airport.iata}] Daily entry for ${todayDate} has source "${row.source}" — leaving row unchanged`
      );
    }
  }

  writeFileSync(dataFile, JSON.stringify(existing, null, 2) + "\n");
  console.log(`[${airport.iata}] Wrote ${dataFile}`);
  return true;
}

async function main() {
  let failed = 0;
  for (const airport of AIRPORTS) {
    const ok = await processAirport(airport);
    if (!ok) failed++;
    await delay(500);
  }
  if (failed === AIRPORTS.length) {
    console.log(`All ${failed} airports failed — exiting 1`);
    process.exit(1);
  }
  console.log("Done.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
