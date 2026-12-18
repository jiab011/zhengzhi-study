#!/usr/bin/env node
/**
 * tools/verify-data.mjs
 *
 * Verifies complete lossless integrity of public/data/zhengzhi/zhengzhi.json
 * and public/data/zhengzhi/zhengzhi.data.js against the golden fingerprint
 * and pre-split git baseline.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const GOLDEN_PAYLOAD_SHA256 = '90307808cfecd276feca4b029c24e606f5f5cd7ef420fda8ca274622cdab9e8b';
const EXPECTED_COUNTS = { units: 60, blanks: 836, pkItems: 519, mcqs: 200 };
const APP_DATA_RE = /<script id="appData" type="application\/json">([\s\S]*?)<\/script>/g;

const DATA_DIR = path.join(ROOT, 'public', 'data', 'zhengzhi');
const JSON_PATH = path.join(DATA_DIR, 'zhengzhi.json');
const DATA_JS_PATH = path.join(DATA_DIR, 'zhengzhi.data.js');
const CHECKSUMS_PATH = path.join(DATA_DIR, 'CHECKSUMS.txt');
const MODULE_JSON_PATH = path.join(ROOT, 'public', 'modules', 'zhengzhi', 'module.json');

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function computeStateFingerprintAndAudit(data) {
  const blankKeys = [];
  const pkKeys = [];
  const mcqKeys = [];
  const noteKeys = [];

  const blankIdSet = new Set();
  const mcqIdSet = new Set();
  const errors = [];

  let unitCount = 0;
  let spanTotal = 0;
  let spanMatch = 0;
  let correctWithSpans = 0;

  if (!data || !Array.isArray(data.parts)) {
    return { errors: ['Top-level parts array missing'] };
  }

  for (const part of data.parts) {
    for (const ch of part.chapters) {
      for (const u of ch.units) {
        unitCount++;
        if (!Array.isArray(u.blocks) || u.blocks.length === 0) {
          errors.push(`Unit ${u.id} missing or empty blocks`);
        }
        if (!Array.isArray(u.paikengGroups) || u.paikengGroups.length === 0) {
          errors.push(`Unit ${u.id} missing or empty paikengGroups`);
        }
        if (!Array.isArray(u.mcqs) || u.mcqs.length === 0) {
          errors.push(`Unit ${u.id} missing or empty mcqs`);
        }

        (u.blocks || []).forEach((b, bi) => {
          noteKeys.push('note:' + u.id + '-b-' + bi);
          if (b.segments) {
            for (const seg of b.segments) {
              if (seg.type === 'blank') {
                if (blankIdSet.has(seg.id)) {
                  errors.push(`Duplicate blank id: ${seg.id}`);
                }
                blankIdSet.add(seg.id);
                blankKeys.push('blank:' + seg.id);
              }
            }
          }
        });

        (u.paikengGroups || []).forEach((g, gi) => {
          (g.items || []).forEach((it, ii) => {
            const pkKey = 'pk:' + u.id + '-pk-' + gi + '-' + ii;
            pkKeys.push(pkKey);
            const spans = Array.isArray(it.spans) ? it.spans : [];
            if (it.isCorrect && spans.length > 0) {
              correctWithSpans++;
              errors.push(`isCorrect item ${pkKey} unexpectedly has ${spans.length} spans`);
            }
            for (const sp of spans) {
              spanTotal++;
              const sliced = String(it.text || '').slice(sp.start, sp.end);
              if (sliced === sp.text) {
                spanMatch++;
              } else {
                errors.push(`Span mismatch in ${pkKey}: slice(${sp.start},${sp.end})="${sliced}" !== "${sp.text}"`);
              }
            }
          });
        });

        for (const m of (u.mcqs || [])) {
          if (mcqIdSet.has(m.id)) {
            errors.push(`Duplicate mcq id: ${m.id}`);
          }
          mcqIdSet.add(m.id);
          mcqKeys.push('mcq:' + m.id);
          if (!m.options || typeof m.options !== 'object' || !(m.answer in m.options)) {
            errors.push(`MCQ ${m.id} answer "${m.answer}" not in options`);
          }
        }
      }
    }
  }

  const orderedKeys = [...blankKeys, ...pkKeys, ...mcqKeys, ...noteKeys];
  return {
    keyFingerprint: sha256(orderedKeys.join('\n')),
    counts: {
      units: unitCount,
      blanks: blankKeys.length,
      pkItems: pkKeys.length,
      mcqs: mcqKeys.length,
      spans: spanTotal,
      spanMatch,
      correctWithSpans,
      stateKeys: orderedKeys.length,
    },
    errors,
  };
}

function tryReadGitHtml(ref) {
  try {
    return execFileSync('git', ['show', `${ref}:public/index.html`], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function extractPayloadFromHtml(html) {
  if (!html) return null;
  const matches = [...html.matchAll(APP_DATA_RE)];
  return matches.length === 1 ? matches[0][1] : null;
}

function locateBaselinePayload(cliBaselineRef) {
  if (cliBaselineRef) {
    const html = tryReadGitHtml(cliBaselineRef);
    const payload = extractPayloadFromHtml(html);
    if (!payload) {
      throw new Error(`Requested baseline ref "${cliBaselineRef}" does not contain <script id="appData"> in public/index.html`);
    }
    return { ref: cliBaselineRef, payload };
  }

  // 1. Check HEAD first (pre-split commit)
  const headPayload = extractPayloadFromHtml(tryReadGitHtml('HEAD'));
  if (headPayload) return { ref: 'HEAD', payload: headPayload };

  // 2. Find latest git commit whose public/index.html contains id="appData"
  try {
    const logOut = execFileSync(
      'git',
      ['log', '--format=%H', '--', 'public/index.html'],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
    for (const sha of logOut.split(/\r?\n/).filter(Boolean)) {
      const payload = extractPayloadFromHtml(tryReadGitHtml(sha));
      if (payload) return { ref: sha.slice(0, 7), payload };
    }
  } catch {}

  return null;
}

function parseChecksums(filePath) {
  const map = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const idx = t.indexOf('=');
    if (idx > 0) map[t.slice(0, idx)] = t.slice(idx + 1);
  }
  return map;
}

function main() {
  const args = process.argv.slice(2);
  let baselineRef = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--baseline' && args[i + 1]) baselineRef = args[++i];
  }

  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail });
  };

  if (!fs.existsSync(JSON_PATH)) {
    console.error(`[FAIL] Missing ${path.relative(ROOT, JSON_PATH)}`);
    process.exit(1);
  }
  if (!fs.existsSync(DATA_JS_PATH)) {
    console.error(`[FAIL] Missing ${path.relative(ROOT, DATA_JS_PATH)}`);
    process.exit(1);
  }

  const jsonText = fs.readFileSync(JSON_PATH, 'utf8');
  const parsed = JSON.parse(jsonText);
  const reserialized = JSON.stringify(parsed);
  const reserializedSha = sha256(reserialized);

  // 1. Golden SHA-256
  check(
    'Golden SHA-256 (minified payload)',
    reserializedSha === GOLDEN_PAYLOAD_SHA256,
    `${reserializedSha}`
  );

  // 2. Baseline git comparison + roundtrip identity + baseline key fingerprint
  const baseline = locateBaselinePayload(baselineRef);
  if (baseline) {
    const baseSha = sha256(baseline.payload);
    check(
      `Git baseline (${baseline.ref}) SHA-256`,
      baseSha === GOLDEN_PAYLOAD_SHA256,
      `${baseSha}`
    );
    check(
      'Roundtrip byte-for-byte identity vs baseline',
      reserialized === baseline.payload,
      `len=${reserialized.length} vs ${baseline.payload.length}`
    );
  } else {
    check(
      'Git baseline lookup',
      false,
      'Could not find pre-split public/index.html in git history'
    );
  }

  // 3. Counts & meta.stats match
  const audit = computeStateFingerprintAndAudit(parsed);
  const ms = parsed.meta?.stats || {};
  const countsOk =
    audit.counts.units === EXPECTED_COUNTS.units &&
    audit.counts.blanks === EXPECTED_COUNTS.blanks &&
    audit.counts.pkItems === EXPECTED_COUNTS.pkItems &&
    audit.counts.mcqs === EXPECTED_COUNTS.mcqs &&
    ms.units === EXPECTED_COUNTS.units &&
    ms.blanks === EXPECTED_COUNTS.blanks &&
    ms.pkItems === EXPECTED_COUNTS.pkItems &&
    ms.mcqs === EXPECTED_COUNTS.mcqs;
  check(
    'Entity counts & meta.stats (60/836/519/200)',
    countsOk,
    `units=${audit.counts.units}, blanks=${audit.counts.blanks}, pkItems=${audit.counts.pkItems}, mcqs=${audit.counts.mcqs}`
  );

  // 4. State key full-sequence fingerprint
  if (baseline) {
    const baseAudit = computeStateFingerprintAndAudit(JSON.parse(baseline.payload));
    check(
      'State key full-sequence fingerprint match',
      audit.keyFingerprint === baseAudit.keyFingerprint && audit.counts.stateKeys === baseAudit.counts.stateKeys,
      `${audit.keyFingerprint} (${audit.counts.stateKeys} ordered keys)`
    );
  }

  // 5. Semantic invariants
  const hasUnsafeTokens = /<\/script>|<!--|\u2028|\u2029/.test(reserialized);
  check(
    'Semantic invariants (unique IDs, span slices, options, safe tokens)',
    audit.errors.length === 0 && !hasUnsafeTokens && audit.counts.spanMatch === audit.counts.spans,
    audit.errors.length === 0
      ? `spans=${audit.counts.spanMatch}/${audit.counts.spans}, errors=0, unsafeTokens=${hasUnsafeTokens}`
      : `errors=${audit.errors.slice(0, 3).join('; ')}`
  );

  // 6. Fallback script byte-for-byte match
  const dataJsText = fs.readFileSync(DATA_JS_PATH, 'utf8');
  const prefix = 'window.__ZZ_DATA__=';
  const suffix = ';';
  const fallbackOk =
    dataJsText.startsWith(prefix) &&
    dataJsText.endsWith(suffix) &&
    dataJsText.slice(prefix.length, -suffix.length) === (baseline ? baseline.payload : reserialized);
  check(
    'Fallback zhengzhi.data.js byte-for-byte match',
    fallbackOk,
    `bytes=${Buffer.byteLength(dataJsText, 'utf8')}`
  );

  // 7. CHECKSUMS.txt consistency & gzip budget (< 140 KB)
  if (fs.existsSync(CHECKSUMS_PATH)) {
    const sums = parseChecksums(CHECKSUMS_PATH);
    const sumsOk =
      sums.payload_sha256 === GOLDEN_PAYLOAD_SHA256 &&
      sums.state_key_fingerprint_sha256 === audit.keyFingerprint &&
      sums.pretty_json_sha256 === sha256(jsonText);
    check(
      'CHECKSUMS.txt consistency',
      sumsOk,
      `payload=${sums.payload_sha256?.slice(0, 12)}..., keys=${sums.state_key_fingerprint_sha256?.slice(0, 12)}...`
    );
  } else {
    check('CHECKSUMS.txt exists', false, 'Missing public/data/zhengzhi/CHECKSUMS.txt');
  }

  const gzip6Bytes = zlib.gzipSync(Buffer.from(jsonText, 'utf8'), { level: 6 }).length;
  check(
    'zhengzhi.json gzip size < 140 KB',
    gzip6Bytes < 140 * 1024,
    `${gzip6Bytes} bytes (${(gzip6Bytes / 1024).toFixed(1)} KB)`
  );

  // 8. Optional module.json sha256Minified alignment
  if (fs.existsSync(MODULE_JSON_PATH)) {
    try {
      const mod = JSON.parse(fs.readFileSync(MODULE_JSON_PATH, 'utf8'));
      check(
        'module.json sha256Minified match',
        mod?.data?.sha256Minified === GOLDEN_PAYLOAD_SHA256,
        `${mod?.data?.sha256Minified || '(missing)'}`
      );
    } catch (err) {
      check('module.json valid JSON', false, err.message);
    }
  }

  let failed = 0;
  for (const r of results) {
    const tag = r.ok ? 'PASS' : 'FAIL';
    if (!r.ok) failed++;
    console.log(`[${tag}] ${r.name} — ${r.detail}`);
  }

  if (failed > 0) {
    console.error(`\n[verify-data] FAILED (${failed}/${results.length} checks failed).`);
    process.exit(1);
  }
  console.log(`\n[verify-data] ALL ${results.length} CHECKS PASSED.`);
}

main();
