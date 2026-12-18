#!/usr/bin/env node
/**
 * tools/split-data.mjs
 *
 * Losslessly extracts the embedded <script id="appData" type="application/json">
 * payload from public/index.html into:
 *   - public/data/zhengzhi/zhengzhi.json       (diff-friendly deterministic pretty JSON)
 *   - public/data/zhengzhi/zhengzhi.data.js    (file:// fallback, exact byte-for-byte payload)
 *   - public/data/zhengzhi/CHECKSUMS.txt       (SHA-256 & state-key sequence fingerprint)
 *
 * Idempotent: if public/index.html has already been split, exits cleanly without
 * overwriting existing generated files (unless --from-git <ref> is explicitly passed).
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
const APP_DATA_RE = /<script id="appData" type="application\/json">([\s\S]*?)<\/script>/g;

const INPUT_HTML = path.join(ROOT, 'public', 'index.html');
const DATA_DIR = path.join(ROOT, 'public', 'data', 'zhengzhi');
const OUT_JSON = path.join(DATA_DIR, 'zhengzhi.json');
const OUT_DATA_JS = path.join(DATA_DIR, 'zhengzhi.data.js');
const OUT_CHECKSUMS = path.join(DATA_DIR, 'CHECKSUMS.txt');

function sha256(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function isPrimitive(v) {
  return v === null || typeof v !== 'object';
}

function isLeafContainer(v) {
  if (isPrimitive(v)) return true;
  if (Array.isArray(v)) {
    return v.length === 0 || (v.length <= 6 && v.every(isPrimitive));
  }
  const vals = Object.values(v);
  if (vals.length === 0) return true;
  return vals.every((item) => {
    if (isPrimitive(item)) return true;
    if (Array.isArray(item) && item.length === 0) return true;
    if (item && !Array.isArray(item) && Object.keys(item).length === 0) return true;
    return false;
  });
}

function formatCompact(v) {
  if (isPrimitive(v)) return JSON.stringify(v);
  if (Array.isArray(v)) {
    return '[' + v.map(formatCompact).join(', ') + ']';
  }
  const entries = Object.keys(v).map((k) => JSON.stringify(k) + ': ' + formatCompact(v[k]));
  return '{ ' + entries.join(', ') + ' }';
}

/**
 * Deterministic pretty JSON formatter:
 * - Preserves exact property insertion order (no key sorting)
 * - Keeps leaf objects (segments, spans, stats, callouts, etc.) on a single line
 * - Keeps array items on separate lines for clean git diffs and line-range reading
 */
function formatPrettyJson(value, indent = 0) {
  if (isPrimitive(value)) return JSON.stringify(value);

  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (isLeafContainer(value)) {
      const compact = formatCompact(value);
      if (compact.length <= 120) return compact;
    }
    const pad = '  '.repeat(indent + 1);
    const closePad = '  '.repeat(indent);
    const lines = value.map((item) => pad + formatPrettyJson(item, indent + 1));
    return '[\n' + lines.join(',\n') + '\n' + closePad + ']';
  }

  const keys = Object.keys(value);
  if (keys.length === 0) return '{}';
  if (isLeafContainer(value)) {
    return formatCompact(value);
  }

  const pad = '  '.repeat(indent + 1);
  const closePad = '  '.repeat(indent);
  const lines = keys.map((k) => pad + JSON.stringify(k) + ': ' + formatPrettyJson(value[k], indent + 1));
  return '{\n' + lines.join(',\n') + '\n' + closePad + '}';
}

function computeStateFingerprintAndStats(data) {
  const blankKeys = [];
  const pkKeys = [];
  const mcqKeys = [];
  const noteKeys = [];
  let unitCount = 0;
  let blockCount = 0;
  let spanCount = 0;

  for (const part of data.parts) {
    for (const ch of part.chapters) {
      for (const u of ch.units) {
        unitCount++;
        u.blocks.forEach((b, bi) => {
          blockCount++;
          noteKeys.push('note:' + u.id + '-b-' + bi);
          if (b.segments) {
            for (const seg of b.segments) {
              if (seg.type === 'blank') {
                blankKeys.push('blank:' + seg.id);
              }
            }
          }
        });
        u.paikengGroups.forEach((g, gi) => {
          g.items.forEach((it, ii) => {
            pkKeys.push('pk:' + u.id + '-pk-' + gi + '-' + ii);
            if (Array.isArray(it.spans)) spanCount += it.spans.length;
          });
        });
        for (const m of u.mcqs) {
          mcqKeys.push('mcq:' + m.id);
        }
      }
    }
  }

  const orderedKeys = [...blankKeys, ...pkKeys, ...mcqKeys, ...noteKeys];
  const keyFingerprint = sha256(orderedKeys.join('\n'));

  return {
    keyFingerprint,
    counts: {
      units: unitCount,
      blanks: blankKeys.length,
      pkItems: pkKeys.length,
      mcqs: mcqKeys.length,
      blocks: blockCount,
      spans: spanCount,
      stateKeys: orderedKeys.length,
    },
  };
}

function parseArgs(argv) {
  const opts = { fromGit: null, writeStrippedHtml: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from-git' && argv[i + 1]) {
      opts.fromGit = argv[++i];
    } else if (argv[i] === '--write-stripped-html' && argv[i + 1]) {
      opts.writeStrippedHtml = argv[++i];
    }
  }
  return opts;
}

function readSourceHtml(opts) {
  if (opts.fromGit) {
    return execFileSync('git', ['show', `${opts.fromGit}:public/index.html`], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
  }
  return fs.readFileSync(INPUT_HTML, 'utf8');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const html = readSourceHtml(opts);

  const matches = [...html.matchAll(APP_DATA_RE)];
  if (matches.length === 0) {
    if (!opts.fromGit && fs.existsSync(OUT_JSON) && fs.existsSync(OUT_DATA_JS)) {
      console.log('[split-data] public/index.html already split (no <script id="appData"> found) and output files exist. Exiting cleanly.');
      process.exit(0);
    }
    throw new Error('Could not find <script id="appData" type="application/json"> in source HTML.');
  }
  if (matches.length !== 1) {
    throw new Error(`Expected exactly 1 <script id="appData"> block, found ${matches.length}.`);
  }

  const rawPayload = matches[0][1];
  const rawSha = sha256(rawPayload);
  if (rawSha !== GOLDEN_PAYLOAD_SHA256) {
    throw new Error(`Payload SHA-256 mismatch!\n  expected: ${GOLDEN_PAYLOAD_SHA256}\n  actual:   ${rawSha}`);
  }

  const parsed = JSON.parse(rawPayload);
  const prettyJson = formatPrettyJson(parsed, 0) + '\n';

  // Strict roundtrip check before writing anything
  const roundtrip = JSON.stringify(JSON.parse(prettyJson));
  if (roundtrip !== rawPayload) {
    throw new Error('Roundtrip check failed: JSON.stringify(JSON.parse(prettyJson)) !== rawPayload');
  }

  const { keyFingerprint, counts } = computeStateFingerprintAndStats(parsed);
  const prettyBuf = Buffer.from(prettyJson, 'utf8');
  const gzip6Len = zlib.gzipSync(prettyBuf, { level: 6 }).length;
  const gzip9Len = zlib.gzipSync(prettyBuf, { level: 9 }).length;
  const lines = prettyJson.split('\n');
  const maxLineBytes = lines.reduce((m, l) => Math.max(m, Buffer.byteLength(l, 'utf8')), 0);

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, prettyJson, 'utf8');
  fs.writeFileSync(OUT_DATA_JS, 'window.__ZZ_DATA__=' + rawPayload + ';', 'utf8');

  const checksumsText = [
    '# Auto-generated by tools/split-data.mjs — do not hand-edit generated data files.',
    `payload_sha256=${rawSha}`,
    `pretty_json_sha256=${sha256(prettyJson)}`,
    `state_key_fingerprint_sha256=${keyFingerprint}`,
    `units=${counts.units}`,
    `blanks=${counts.blanks}`,
    `pk_items=${counts.pkItems}`,
    `mcqs=${counts.mcqs}`,
    `blocks=${counts.blocks}`,
    `spans=${counts.spans}`,
    `state_keys=${counts.stateKeys}`,
    `pretty_bytes=${prettyBuf.length}`,
    `pretty_lines=${lines.length - 1}`,
    `pretty_max_line_bytes=${maxLineBytes}`,
    `pretty_gzip6_bytes=${gzip6Len}`,
    `pretty_gzip9_bytes=${gzip9Len}`,
    '',
  ].join('\n');
  fs.writeFileSync(OUT_CHECKSUMS, checksumsText, 'utf8');

  if (opts.writeStrippedHtml) {
    const outPath = path.resolve(ROOT, opts.writeStrippedHtml);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const stripped = html.replace(APP_DATA_RE, '<!-- appData extracted to public/data/zhengzhi/zhengzhi.json -->');
    fs.writeFileSync(outPath, stripped, 'utf8');
    console.log(`[split-data] Wrote stripped HTML: ${path.relative(ROOT, outPath)} (${Buffer.byteLength(stripped, 'utf8')} bytes)`);
  }

  console.log('[split-data] Extraction complete:');
  console.log(`  payload_sha256:    ${rawSha}`);
  console.log(`  state_key_sha256:  ${keyFingerprint}`);
  console.log(`  counts:            units=${counts.units}, blanks=${counts.blanks}, pkItems=${counts.pkItems}, mcqs=${counts.mcqs}`);
  console.log(`  zhengzhi.json:     ${prettyBuf.length} bytes, ${lines.length - 1} lines (max line ${maxLineBytes} B), gzip6=${gzip6Len} B, gzip9=${gzip9Len} B`);
  console.log(`  zhengzhi.data.js:  ${Buffer.byteLength('window.__ZZ_DATA__=' + rawPayload + ';', 'utf8')} bytes`);
}

main();
