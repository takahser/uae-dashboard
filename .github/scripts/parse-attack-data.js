#!/usr/bin/env node
/**
 * parse-attack-data.js
 * Parse tweet cache and extract structured attack data (Groq on CI, Claude CLI locally).
 * Runs daily via CI to process new tweets from tweet-cache/{country}.json.
 *
 * Env:
 *   GROQ_API_KEY    — required on CI (CI=true forces Groq; locally Claude CLI is tried first)
 *   GROQ_MODEL      — Groq model (default: openai/gpt-oss-120b)
 *   TWEET_CACHE_DIR — tweet cache directory (default: .github/scripts/tweet-cache)
 *   ATTACK_DATA_DIR — data file directory (default: public)
 *   PARSE_LOG       — processing log path (default: .github/scripts/parse-attack-data.log)
 *   DRY_RUN         — "true" to skip writing data files
 *
 * Exit code: 0 when every country succeeded or had nothing to do; 1 when any
 * country failed (missing/stale cache, LLM errors). A failed country's data
 * file is left byte-identical.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");

const DRY_RUN = process.env.DRY_RUN === "true";
const BATCH_SIZE = 10;

const TWEET_WINDOW_MS = 48 * 60 * 60 * 1000;      // re-read tweets up to 48h before lastUpdated
const CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000; // tweet cache older than 3 days is stale
const MAX_RETRIES = 3;                            // per batch, on HTTP 429
const MAX_RETRY_WAIT_S = 90;                      // longer wait means the daily quota is used up
const MIN_ENTRY_DATE = Date.UTC(2026, 1, 27);     // earliest valid entry date: 2026-02-27

const COUNTRIES = ["uae", "bahrain", "kuwait", "qatar", "saudi", "israel", "iran"];

const CACHE_DIR = process.env.TWEET_CACHE_DIR || path.join(ROOT, ".github/scripts/tweet-cache");
const DATA_DIR = process.env.ATTACK_DATA_DIR || path.join(ROOT, "public");
const LOG_PATH = process.env.PARSE_LOG || path.join(ROOT, ".github/scripts/parse-attack-data.log");

// --- LLM caller: Claude CLI with Groq fallback ---

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function callGroq(prompt) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("GROQ_API_KEY not set");
  const model = process.env.GROQ_MODEL || "openai/gpt-oss-120b";

  for (let attempt = 0; ; attempt++) {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: prompt },
        ],
        max_tokens: 4096,
        temperature: 0,
      }),
    });

    if (res.status === 429) {
      const header = res.headers.get("retry-after");
      let waitSec = 60;
      if (header) {
        const parsed = Number.parseInt(header, 10);
        if (Number.isFinite(parsed) && parsed >= 0) waitSec = parsed;
      }
      if (waitSec > MAX_RETRY_WAIT_S) {
        throw new Error(`Groq HTTP 429: retry-after ${waitSec}s (> ${MAX_RETRY_WAIT_S}s) — daily quota used up`);
      }
      if (attempt >= MAX_RETRIES) {
        throw new Error(`Groq HTTP 429: gave up after ${MAX_RETRIES} retries`);
      }
      console.log(`  Groq rate-limited (429), waiting ${waitSec}s (retry ${attempt + 1}/${MAX_RETRIES})...`);
      await sleep(waitSec * 1000);
      continue;
    }

    if (!res.ok) throw new Error(`Groq HTTP ${res.status}: ${await res.text()}`);
    const data = await res.json();
    return data.choices[0].message.content;
  }
}

function callClaudeCLI(prompt) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // force Claude Code subscription
  const result = spawnSync("claude", ["--print", "--model", "haiku", "--output-format", "json"], {
    input: prompt,
    encoding: "utf8",
    env,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr || "claude failed");
  const out = JSON.parse(result.stdout);
  return out.result || out.content || "";
}

async function callClaude(prompt) {
  // On GH Actions, claude CLI is not available — use Groq
  if (process.env.CI) return callGroq(prompt);
  try {
    return callClaudeCLI(prompt);
  } catch (e) {
    console.warn("  Claude CLI failed, falling back to Groq:", e.message);
    return callGroq(prompt);
  }
}

const SYSTEM_PROMPT = `You are a military data extractor. Extract structured attack data from official MoD tweets. Return ONLY valid JSON — no prose. If a tweet has no numeric attack data, skip it.`;

function buildUserPrompt(country, tweets) {
  const schema = `{
  "entries": [
    {
      "date": "YYYY-MM-DD (from tweet timestamp)",
      "reportingType": "engaged" or "intercepted",
      "ballisticEngaged": number (omit if not present),
      "ballisticIntercepted": number (omit if not present),
      "cruiseEngaged": number (omit if not present),
      "cruiseIntercepted": number (omit if not present),
      "dronesEngaged": number (omit if not present),
      "dronesIntercepted": number (omit if not present),
      "total": sum of all detected/engaged/intercepted counts,
      "source": "tweet URL"
    }
  ],
  "skipped": ["url: reason", ...]
}`;

  const tweetBlock = tweets
    .map(
      (t, i) =>
        `Tweet ${i + 1}:\n  Date: ${t.time}\n  URL: ${t.url}\n  Text: ${t.text}`
    )
    .join("\n\n");

  return `Country: ${country}

Extract attack data from these tweets. Use "engaged" if the tweet says "engaged", use "intercepted" if it says "intercepted" or uses Arabic interception terms. Use the date from the tweet timestamp (YYYY-MM-DD). Include the tweet URL as source.

Use ONLY the numbers for that day. Ministry tweets often also report totals "since the start of the attacks" — ignore those cumulative totals and extract only the figures for that day.

Expected JSON schema:
${schema}

Tweets:
${tweetBlock}`;
}

async function extractBatch(country, tweets) {
  const prompt = `${SYSTEM_PROMPT}\n\n${buildUserPrompt(country, tweets)}`;
  const raw = await callClaude(prompt);

  // Parse JSON from response (handle markdown code fences)
  let jsonStr = raw;
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) jsonStr = fenceMatch[1];
  jsonStr = jsonStr.trim();

  const parsed = JSON.parse(jsonStr);
  return parsed;
}

// --- Helpers ---

function formatLabel(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const months = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
}

function calculateTotal(entry) {
  let total = 0;
  if (entry.reportingType === "engaged") {
    if (typeof entry.ballisticEngaged === "number") total += entry.ballisticEngaged;
    if (typeof entry.cruiseEngaged === "number") total += entry.cruiseEngaged;
    if (typeof entry.dronesEngaged === "number") total += entry.dronesEngaged;
  } else {
    if (typeof entry.ballisticIntercepted === "number") total += entry.ballisticIntercepted;
    if (typeof entry.cruiseIntercepted === "number") total += entry.cruiseIntercepted;
    if (typeof entry.dronesIntercepted === "number") total += entry.dronesIntercepted;
  }
  // Fallback: try detected fields
  if (total === 0) {
    if (typeof entry.ballisticDetected === "number") total += entry.ballisticDetected;
    if (typeof entry.cruiseDetected === "number") total += entry.cruiseDetected;
    if (typeof entry.dronesDetected === "number") total += entry.dronesDetected;
  }
  return total || undefined;
}

// Weapon fields replaced on revise — the prompt extracts no casualty counts,
// so a revision must never touch killed/injured (or any other row field)
const REVISE_FIELDS = [
  "ballisticDetected", "ballisticIntercepted", "ballisticEngaged", "ballisticImpacted",
  "cruiseDetected", "cruiseIntercepted", "cruiseEngaged", "cruiseImpacted",
  "dronesDetected", "dronesIntercepted", "dronesEngaged", "dronesImpacted",
];

// Fields summed into cumulative totals
const SUM_FIELDS = [...REVISE_FIELDS, "killed", "injured"];

function isValidEntryDate(dateStr) {
  if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const d = new Date(dateStr + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return false;
  // Reject dates the calendar rolls over, e.g. 2026-02-30 → 2026-03-02
  if (d.toISOString().slice(0, 10) !== dateStr) return false;
  if (d.getTime() < MIN_ENTRY_DATE) return false;
  return dateStr <= new Date().toISOString().slice(0, 10); // string compare: YYYY-MM-DD
}

// The total a row would carry after a merge: the sum of its own weapon
// counts, falling back to the model-stated total only when no counts exist.
// mergeEntries must compare exactly this value — comparing the model's
// `total` instead would revise rows down and re-revise them on every run.
function effectiveTotal(row) {
  const calc = calculateTotal(row);
  if (calc !== undefined) return calc;
  return typeof row.total === "number" ? row.total : 0;
}

// Rows this parser could have written (x.com source, no numeric *Detected).
// Hand-checked rows fail this check and must never be revised.
function isParserWrittenRow(row) {
  if (typeof row.source !== "string") return false;
  let host;
  try {
    host = new URL(row.source).hostname;
  } catch {
    return false; // unparseable source — treat as hand-checked
  }
  if (host !== "x.com" && !host.endsWith(".x.com")) return false;
  return !["ballisticDetected", "cruiseDetected", "dronesDetected"].some(
    f => typeof row[f] === "number"
  );
}

// --- Merge Logic ---

function mergeEntries(data, entries) {
  const byDate = new Map(data.daily.map(e => [e.date, e]));
  let added = 0, revised = 0, kept = 0;

  for (const entry of entries) {
    const existing = byDate.get(entry.date);

    if (!existing) {
      const dailyEntry = {
        date: entry.date,
        label: formatLabel(entry.date),
        source: entry.source,
      };
      for (const field of ["reportingType", ...SUM_FIELDS, "notes"]) {
        if (entry[field] !== undefined && entry[field] !== null) dailyEntry[field] = entry[field];
      }
      const total = calculateTotal(dailyEntry);
      if (total !== undefined) dailyEntry.total = total;
      else if (typeof entry.total === "number") dailyEntry.total = entry.total;

      data.daily.push(dailyEntry);
      byDate.set(entry.date, dailyEntry);
      added++;
      continue;
    }

    const entryTotal = effectiveTotal(entry);
    const existingTotal = effectiveTotal(existing);
    if (entryTotal <= existingTotal) {
      kept++;
      continue;
    }

    if (!isParserWrittenRow(existing)) {
      console.log(`  Keeping hand-checked row for ${entry.date} (total ${existingTotal}, entry total ${entryTotal} larger)`);
      kept++;
      continue;
    }

    console.log(`  Revising ${entry.date}: total ${existingTotal} -> ${entryTotal}`);
    for (const field of REVISE_FIELDS) {
      if (entry[field] !== undefined && entry[field] !== null) existing[field] = entry[field];
      else delete existing[field];
    }
    if (entry.reportingType !== undefined && entry.reportingType !== null) {
      existing.reportingType = entry.reportingType;
    } else {
      delete existing.reportingType;
    }
    existing.source = entry.source;
    const calc = calculateTotal(existing);
    if (calc !== undefined) existing.total = calc;
    else if (typeof entry.total === "number") existing.total = entry.total;
    else delete existing.total;
    existing.revised = true;
    revised++;
  }

  data.daily.sort((a, b) => a.date.localeCompare(b.date));
  return { added, revised, kept };
}

// --- Cumulative Update (change-based, never rebuilt from daily[]) ---

function dailyFieldSum(daily, field) {
  return daily.reduce((acc, e) => acc + (typeof e[field] === "number" ? e[field] : 0), 0);
}

function updateCumulative(data, sumsBefore) {
  if (!data.cumulative) data.cumulative = {};
  const cum = data.cumulative;

  // new value = old value + (sum of daily rows after the merge − sum before);
  // null/undefined counts as 0, and the field is only written when it changed
  for (const field of SUM_FIELDS) {
    const change = dailyFieldSum(data.daily, field) - (sumsBefore[field] || 0);
    if (change === 0) continue;
    const oldValue = typeof cum[field] === "number" ? cum[field] : 0;
    cum[field] = oldValue + change;
  }

  // Aggregate ballistic/drones only when the engaged side moved
  const ballisticEngagedChange =
    dailyFieldSum(data.daily, "ballisticEngaged") - (sumsBefore.ballisticEngaged || 0);
  if (ballisticEngagedChange !== 0) {
    cum.ballistic =
      (typeof cum.ballisticDetected === "number" ? cum.ballisticDetected : 0) +
      (typeof cum.ballisticEngaged === "number" ? cum.ballisticEngaged : 0);
  }
  const dronesEngagedChange =
    dailyFieldSum(data.daily, "dronesEngaged") - (sumsBefore.dronesEngaged || 0);
  if (dronesEngagedChange !== 0) {
    cum.drones =
      (typeof cum.dronesDetected === "number" ? cum.dronesDetected : 0) +
      (typeof cum.dronesEngaged === "number" ? cum.dronesEngaged : 0);
  }
}

// --- Per-Country Processing ---

async function processCountry(country) {
  console.log(`\nProcessing ${country}...`);

  // 1. Load tweet cache
  const cachePath = path.join(CACHE_DIR, `${country}.json`);
  if (!fs.existsSync(cachePath)) {
    throw new Error(`no tweet cache file: ${cachePath}`);
  }
  const cache = JSON.parse(fs.readFileSync(cachePath, "utf-8"));

  // 2. Cache freshness — fetchedAt is when the sync ran; a dead KB feed must
  //    not produce a "fresh" cache
  const fetchedAtMs = Date.parse(cache.fetchedAt);
  if (!cache.fetchedAt || Number.isNaN(fetchedAtMs)) {
    throw new Error(`missing or invalid fetchedAt in ${cachePath}`);
  }
  if (Date.now() - fetchedAtMs > CACHE_MAX_AGE_MS) {
    console.log(`  STALE tweet cache for ${country}: ${cache.fetchedAt}`);
    throw new Error(`stale tweet cache (fetchedAt: ${cache.fetchedAt})`);
  }

  // 3. Load country data
  const dataPath = path.join(DATA_DIR, `data-${country}.json`);
  const data = fs.existsSync(dataPath)
    ? JSON.parse(fs.readFileSync(dataPath, "utf-8"))
    : { daily: [], cumulative: {}, lastUpdated: null };

  if (!data.cumulative) data.cumulative = {};
  if (!data.daily) data.daily = [];

  // 4. Select tweets newer than lastUpdated minus 48h, so a tweet posted
  //    before a run but synced after it is still read once
  const lastUpdated = data.lastUpdated ? new Date(data.lastUpdated) : new Date(0);
  const cutoff = new Date(lastUpdated.getTime() - TWEET_WINDOW_MS);
  const newTweets = (cache.tweets || []).filter(t => new Date(t.time) > cutoff);

  if (newTweets.length === 0) {
    console.log(`  Skipped: no new tweets (lastUpdated: ${data.lastUpdated})`);
    return { country, status: "skipped", reason: "no new tweets" };
  }

  console.log(`  Found ${newTweets.length} new tweets (after ${cutoff.toISOString()})`);

  // 5. Extract in batches
  const allEntries = [];
  const allSkipped = [];
  for (let i = 0; i < newTweets.length; i += BATCH_SIZE) {
    const batch = newTweets.slice(i, i + BATCH_SIZE);
    console.log(`  Extracting batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} tweets)...`);
    const result = await extractBatch(country, batch);
    if (result.entries) allEntries.push(...result.entries);
    if (result.skipped) allSkipped.push(...result.skipped);
  }
  console.log(`  Extracted ${allEntries.length} entries, ${allSkipped.length} skipped`);
  if (allSkipped.length > 0) {
    for (const s of allSkipped) console.log(`    Skipped: ${s}`);
  }

  // 6. Reject entries with impossible dates
  const validEntries = [];
  for (const entry of allEntries) {
    if (isValidEntryDate(entry.date)) {
      validEntries.push(entry);
    } else {
      console.log(`  Rejected entry with invalid date ${JSON.stringify(entry.date)} (source: ${entry.source || "unknown"})`);
    }
  }

  if (validEntries.length === 0) {
    console.log(`  No extractable data`);
    return { country, status: "skipped", reason: "no extractable data" };
  }

  // 7. Merge entries
  const sumsBefore = {};
  for (const field of SUM_FIELDS) sumsBefore[field] = dailyFieldSum(data.daily, field);
  const { added, revised, kept } = mergeEntries(data, validEntries);
  console.log(`  Merged: ${added} added, ${revised} revised, ${kept} kept`);

  // 8. Update cumulative totals by the delta of the daily sums
  updateCumulative(data, sumsBefore);

  // 9. Update lastUpdated
  data.lastUpdated = new Date().toISOString();

  // 10. Write back
  if (DRY_RUN) {
    console.log(`  DRY RUN — would write to ${dataPath}`);
    console.log(`  New daily entries: ${JSON.stringify(data.daily.slice(-3), null, 2)}`);
  } else {
    fs.writeFileSync(dataPath, JSON.stringify(data, null, 2) + "\n");
    console.log(`  Wrote ${dataPath}`);
  }

  return { country, status: "updated", added, revised, kept };
}

// --- Main ---

async function main() {
  console.log("=== parse-attack-data.js ===");
  console.log(`Date: ${new Date().toISOString()}`);
  console.log(`Dry run: ${DRY_RUN}`);

  const log = [];
  let failures = 0;

  for (const country of COUNTRIES) {
    try {
      const result = await processCountry(country);
      log.push(result);
    } catch (e) {
      console.error(`  Failed: ${e.message}`);
      log.push({ country, status: "failed", reason: e.message });
      failures++;
    }
  }

  // Always write the processing log
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  fs.writeFileSync(LOG_PATH, JSON.stringify(log, null, 2) + "\n");
  console.log(`\nLog written to ${LOG_PATH}`);

  // Summary
  console.log("\n=== Summary ===");
  for (const entry of log) {
    const detail = entry.added !== undefined ? ` (+${entry.added} entries)` : "";
    const reason = entry.reason ? ` — ${entry.reason}` : "";
    console.log(`  ${entry.country}: ${entry.status}${detail}${reason}`);
  }

  if (failures > 0) {
    console.error(`\n${failures} of ${COUNTRIES.length} countries failed`);
    process.exitCode = 1;
  }
}

main().catch(e => { console.error(e); process.exit(1); });
