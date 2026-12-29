import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

/**
 * Extract the top-level JSON object literal assigned inside a JS manifest file
 * (e.g. `global.GeminiCatRigManifest = {...};`), skipping string literals cleanly.
 */
export function extractManifestJsonObject(source) {
  const assignMatch = /=\s*\{/.exec(source);
  const start = assignMatch ? source.indexOf('{', assignMatch.index) : source.indexOf('{');
  if (start < 0) {
    throw new Error('No opening "{" found in manifest source');
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  throw new Error('Unterminated JSON object in manifest source');
}

/**
 * Strict recursive-descent JSON parser that reports duplicate object keys
 * within the same object scope (using dotted key paths).
 */
export function findDuplicateJsonKeys(jsonText) {
  let i = 0;
  const duplicates = [];
  const len = jsonText.length;

  const skipWs = () => {
    while (i < len) {
      const c = jsonText.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i += 1;
      else break;
    }
  };

  const readString = () => {
    if (jsonText[i] !== '"') {
      throw new Error(`Expected '"' at offset ${i}`);
    }
    const start = i;
    i += 1;
    while (i < len) {
      const ch = jsonText[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return JSON.parse(jsonText.slice(start, i));
      }
      i += 1;
    }
    throw new Error(`Unterminated string starting at offset ${start}`);
  };

  const readValue = (pathPrefix) => {
    skipWs();
    if (i >= len) throw new Error('Unexpected end of JSON input');
    const ch = jsonText[i];
    if (ch === '{') {
      i += 1;
      skipWs();
      const seen = new Set();
      if (jsonText[i] === '}') {
        i += 1;
        return;
      }
      while (i < len) {
        skipWs();
        const key = readString();
        skipWs();
        if (jsonText[i] !== ':') {
          throw new Error(`Expected ':' after key "${key}" at offset ${i}`);
        }
        i += 1;
        const fullKey = pathPrefix ? `${pathPrefix}.${key}` : key;
        if (seen.has(key)) {
          duplicates.push(fullKey);
        } else {
          seen.add(key);
        }
        readValue(fullKey);
        skipWs();
        const sep = jsonText[i];
        if (sep === ',') {
          i += 1;
          continue;
        }
        if (sep === '}') {
          i += 1;
          return;
        }
        throw new Error(`Expected ',' or '}' at offset ${i}`);
      }
      throw new Error('Unterminated object');
    }
    if (ch === '[') {
      i += 1;
      skipWs();
      if (jsonText[i] === ']') {
        i += 1;
        return;
      }
      while (i < len) {
        readValue(`${pathPrefix}[]`);
        skipWs();
        const sep = jsonText[i];
        if (sep === ',') {
          i += 1;
          continue;
        }
        if (sep === ']') {
          i += 1;
          return;
        }
        throw new Error(`Expected ',' or ']' at offset ${i}`);
      }
      throw new Error('Unterminated array');
    }
    if (ch === '"') {
      readString();
      return;
    }
    const start = i;
    while (i < len && !/[\s,}\]]/.test(jsonText[i])) {
      i += 1;
    }
    if (i === start) {
      throw new Error(`Unexpected token '${ch}' at offset ${i}`);
    }
  };

  readValue('');
  return duplicates;
}

function listFiles(dirPath, predicate) {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && predicate(entry.name))
    .map((entry) => join(dirPath, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

function detectPythonCommand() {
  for (const bin of ['python', 'python3']) {
    try {
      const res = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true });
      if (res.status === 0) return bin;
    } catch {}
  }
  return '';
}

function runStaticChecks({ skipPython = false, requirePython = false } = {}) {
  const errors = [];
  const summary = {
    jsChecked: 0,
    jsonChecked: 0,
    manifestsChecked: 0,
    pyChecked: 0,
    pySkipped: false,
  };

  const rel = (p) => relative(REPO_ROOT, p).replace(/\\/g, '/');

  // 1. node --check on media/*.js, sidecar/*.mjs, hooks/*.mjs, scripts/*.mjs
  const jsFiles = [
    ...listFiles(join(REPO_ROOT, 'media'), (n) => n.endsWith('.js')),
    ...listFiles(join(REPO_ROOT, 'sidecar'), (n) => n.endsWith('.mjs')),
    ...listFiles(join(REPO_ROOT, 'hooks'), (n) => n.endsWith('.mjs')),
    ...listFiles(join(REPO_ROOT, 'scripts'), (n) => n.endsWith('.mjs')),
  ];
  for (const file of jsFiles) {
    const res = spawnSync(process.execPath, ['--check', file], {
      encoding: 'utf8',
      windowsHide: true,
    });
    summary.jsChecked += 1;
    if (res.status !== 0) {
      errors.push(`[node --check] ${rel(file)}: ${String(res.stderr || res.stdout || 'syntax error').trim()}`);
    }
  }

  // 2. JSON parse check on media/*.json and package.json
  const jsonFiles = [
    join(REPO_ROOT, 'package.json'),
    ...listFiles(join(REPO_ROOT, 'media'), (n) => n.endsWith('.json')),
  ];
  for (const file of jsonFiles) {
    summary.jsonChecked += 1;
    try {
      JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      errors.push(`[json] ${rel(file)}: ${err?.message || err}`);
    }
  }

  // 3. Duplicate-key check on catRigManifest*.js and catRigManifest*.json
  const rigManifests = [
    ...listFiles(join(REPO_ROOT, 'media'), (n) => /^catRigManifest.*\.(js|json)$/i.test(n)),
  ];
  for (const file of rigManifests) {
    summary.manifestsChecked += 1;
    try {
      const raw = readFileSync(file, 'utf8');
      const jsonText = file.endsWith('.js') ? extractManifestJsonObject(raw) : raw;
      JSON.parse(jsonText);
      const dups = findDuplicateJsonKeys(jsonText);
      if (dups.length > 0) {
        errors.push(`[duplicate-keys] ${rel(file)}: duplicate keys: ${dups.join(', ')}`);
      }
    } catch (err) {
      errors.push(`[manifest] ${rel(file)}: ${err?.message || err}`);
    }
  }

  // 4. python -m py_compile on desktop/*.py and tests/*.py
  const pyFiles = [
    ...listFiles(join(REPO_ROOT, 'desktop'), (n) => n.endsWith('.py')),
    ...listFiles(join(REPO_ROOT, 'tests'), (n) => n.endsWith('.py')),
  ];
  if (skipPython) {
    summary.pySkipped = true;
  } else {
    const pyBin = detectPythonCommand();
    if (!pyBin) {
      summary.pySkipped = true;
      if (requirePython) {
        errors.push('[py_compile] Python executable not found (--require-python set)');
      } else {
        console.warn('[check:static] Warning: python not found on PATH; skipped py_compile.');
      }
    } else if (pyFiles.length > 0) {
      const res = spawnSync(pyBin, ['-m', 'py_compile', ...pyFiles], {
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      });
      summary.pyChecked = pyFiles.length;
      if (res.status !== 0) {
        errors.push(`[py_compile] ${String(res.stderr || res.stdout || 'compile failed').trim()}`);
      }
    }
  }

  return { errors, summary };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const args = new Set(process.argv.slice(2));
  const { errors, summary } = runStaticChecks({
    skipPython: args.has('--skip-python'),
    requirePython: args.has('--require-python'),
  });
  const pyNote = summary.pySkipped ? 'skipped' : `${summary.pyChecked} ok`;
  console.log(
    `[check:static] JS/MJS: ${summary.jsChecked}, JSON: ${summary.jsonChecked}, ` +
      `Rig manifests: ${summary.manifestsChecked}, Python: ${pyNote}`,
  );
  if (errors.length > 0) {
    for (const msg of errors) {
      console.error(`FAIL ${msg}`);
    }
    process.exitCode = 1;
  } else {
    console.log('[check:static] All static checks passed.');
  }
}
