import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse as parsePath, resolve } from 'node:path';
import { withFileLockSync, writeFileAtomicSync, writeJsonAtomicSync } from './atomicFs.mjs';
import { readJsonSafe, resolvePluginDataDir } from './telemetryShared.mjs';

export const ROADMAP_FILENAME = '.feature-roadmap.json';
export const ROADMAP_REGISTRY_FILENAME = 'roadmap-registry.json';
export const ROADMAP_MD_FILENAME = 'ROADMAP.md';
export const MAX_ROADMAP_ITEMS = 200;
export const MAX_ROADMAP_PROJECTS = 32;
export const VALID_ROADMAP_STATUSES = ['todo', 'doing', 'blocked', 'done'];
export const VALID_ROADMAP_SOURCES = ['', 'public', 'field', 'design'];

const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'out',
  'build',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
  '.cache',
  'tmp',
  '_archive_refs',
  'exports',
]);

export const DEFAULT_ROADMAP_LAYERS = [
  { id: 'data', label: '数据来源层', labelEn: 'Data Sources' },
  { id: 'feature', label: '功能层', labelEn: 'Features' },
  { id: 'ui', label: 'UI 呈现层', labelEn: 'UI Layer' },
];

function cleanStr(val, maxLen = 200) {
  return String(val ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
}

function cleanSingleLine(val, maxLen = 120) {
  return cleanStr(val, maxLen).replace(/\s+/g, ' ');
}

function slugId(raw, fallback = 'item') {
  const s = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return s || fallback;
}

function safeRealpath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isPathInside(parentDir, candidatePath) {
  const parent = safeRealpath(parentDir);
  const child = safeRealpath(candidatePath);
  const normP = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const normC = process.platform === 'win32' ? child.toLowerCase() : child;
  const sep = process.platform === 'win32' ? '\\' : '/';
  return normC === normP || normC.startsWith(normP.endsWith(sep) ? normP : normP + sep);
}

function normalizeStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'in_progress' || s === 'wip' || s === 'active') return 'doing';
  if (s === 'open' || s === 'pending') return 'todo';
  if (s === 'complete' || s === 'completed' || s === 'resolved') return 'done';
  return VALID_ROADMAP_STATUSES.includes(s) ? s : 'todo';
}

function normalizePriority(raw) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return 2;
  return Math.max(1, Math.min(3, n));
}

function normalizeDataSource(raw) {
  const s = String(raw || '').trim().toLowerCase();
  return VALID_ROADMAP_SOURCES.includes(s) ? s : '';
}

function normalizeLayers(rawLayers, items = []) {
  const seen = new Set();
  const out = [];
  const src = Array.isArray(rawLayers) && rawLayers.length > 0 ? rawLayers : DEFAULT_ROADMAP_LAYERS;
  for (const l of src) {
    if (!l || typeof l !== 'object') continue;
    const id = slugId(l.id || l.label || l.labelEn, '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = cleanSingleLine(l.label || l.name || id, 40) || id;
    const labelEn = cleanSingleLine(l.labelEn || l.label || id, 40) || label;
    out.push({ id, label, labelEn });
  }
  for (const it of items) {
    const lid = slugId(it?.layer, '');
    if (lid && !seen.has(lid)) {
      seen.add(lid);
      out.push({ id: lid, label: lid, labelEn: lid });
    }
  }
  return out.length > 0 ? out : DEFAULT_ROADMAP_LAYERS.map((x) => ({ ...x }));
}

function makeDefaultPrompt(item) {
  const tgt = item.target ? `（涉及 ${item.target}）` : '';
  const tail = item.detail ? `具体要求：${item.detail}` : '';
  return `请帮我推进项目功能清单中的这一项：${item.title}${tgt}。${tail}`.slice(0, 420);
}

export function normalizeRoadmapItem(raw, layers = DEFAULT_ROADMAP_LAYERS, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const title = cleanSingleLine(raw.title ?? raw.text ?? '', 80);
  if (!title) return null;
  const validLayerIds = new Set(layers.map((l) => l.id));
  const rawLayer = slugId(raw.layer, layers[0]?.id || 'feature');
  const layer = validLayerIds.has(rawLayer) ? rawLayer : (rawLayer || layers[0]?.id || 'feature');
  const status = normalizeStatus(raw.status);
  const priority = normalizePriority(raw.priority);
  const dataSource = normalizeDataSource(raw.dataSource);
  const detail = cleanStr(raw.detail ?? '', 400);
  const target = cleanSingleLine(raw.target ?? '', 64);
  const id = cleanSingleLine(raw.id ?? '', 48) || `rm-${createHash('sha1').update(`${layer}:${title}`).digest('hex').slice(0, 8)}`;
  const prompt = cleanStr(raw.prompt ?? '', 480) || makeDefaultPrompt({ title, detail, target });
  const updatedAtMs = Number(raw.updatedAtMs) > 0 ? Number(raw.updatedAtMs) : nowMs;
  return { id, layer, status, priority, dataSource, title, detail, target, prompt, updatedAtMs };
}

export function computeRoadmapSummary(layers, items) {
  const counts = { total: items.length, todo: 0, doing: 0, blocked: 0, done: 0, pct: 0 };
  const byLayer = {};
  for (const l of layers) {
    byLayer[l.id] = { id: l.id, label: l.label, labelEn: l.labelEn, total: 0, todo: 0, doing: 0, blocked: 0, done: 0, pct: 0 };
  }
  for (const it of items) {
    const st = normalizeStatus(it.status);
    counts[st] += 1;
    if (!byLayer[it.layer]) {
      byLayer[it.layer] = { id: it.layer, label: it.layer, labelEn: it.layer, total: 0, todo: 0, doing: 0, blocked: 0, done: 0, pct: 0 };
    }
    byLayer[it.layer].total += 1;
    byLayer[it.layer][st] += 1;
  }
  counts.pct = counts.total > 0 ? Math.round((counts.done / counts.total) * 100) : 0;
  for (const key of Object.keys(byLayer)) {
    const b = byLayer[key];
    b.pct = b.total > 0 ? Math.round((b.done / b.total) * 100) : 0;
  }
  return { ...counts, byLayer };
}

export function normalizeRoadmapDoc(raw, fallbackProject = 'project', nowMs = Date.now()) {
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const project = cleanSingleLine(doc.project || fallbackProject, 64) || 'project';
  const name = cleanSingleLine(doc.name || project, 80) || project;
  const nameEn = cleanSingleLine(doc.nameEn || name, 80) || name;
  const storyline = cleanSingleLine(doc.storyline || '', 180);
  const uiDirection = cleanSingleLine(doc.uiDirection || '', 180);
  const rawItems = Array.isArray(doc.items) ? doc.items : [];
  const prelimLayers = normalizeLayers(doc.layers, rawItems);
  const seenIds = new Set();
  const items = [];
  for (const entry of rawItems) {
    const norm = normalizeRoadmapItem(entry, prelimLayers, nowMs);
    if (!norm || seenIds.has(norm.id)) continue;
    seenIds.add(norm.id);
    items.push(norm);
    if (items.length >= MAX_ROADMAP_ITEMS) break;
  }
  const layers = normalizeLayers(prelimLayers, items);
  const updatedAtMs = Number(doc.updatedAtMs) > 0 ? Number(doc.updatedAtMs) : nowMs;
  return {
    version: 1,
    project,
    name,
    nameEn,
    storyline,
    uiDirection,
    updatedAtMs,
    layers,
    items,
  };
}

export function buildProjectId(dirPath) {
  const real = safeRealpath(dirPath);
  const norm = process.platform === 'win32' ? real.toLowerCase() : real;
  return `${slugId(basename(real), 'proj')}-${createHash('sha1').update(norm).digest('hex').slice(0, 8)}`;
}

function getRegistryPath(dataDir) {
  return join(resolvePluginDataDir(dataDir), ROADMAP_REGISTRY_FILENAME);
}

function normalizePathKey(p) {
  const cleaned = resolve(p).replace(/[\\/]+$/, '') || parsePath(resolve(p)).root;
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

function isSymlinkPath(p) {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function getForbiddenExactDirs(env = process.env) {
  const exact = new Set();
  const add = (p) => {
    if (p && typeof p === 'string' && p.trim()) {
      exact.add(normalizePathKey(safeRealpath(p.trim())));
      exact.add(normalizePathKey(resolve(p.trim())));
    }
  };
  add(homedir());
  if (process.platform === 'win32') {
    const sysDrive = (env.SystemDrive || 'C:').replace(/[\\/]*$/, '') + '\\';
    add(sysDrive);
    add(join(sysDrive, 'Users'));
    add(env.USERPROFILE);
    add(env.APPDATA);
    add(env.LOCALAPPDATA);
    add(tmpdir());
  } else {
    add('/');
    add('/home');
    add('/Users');
    add(env.HOME);
  }
  return exact;
}

function getForbiddenSubtreeDirs(env = process.env) {
  const trees = [];
  const add = (p) => {
    if (p && typeof p === 'string' && p.trim()) {
      trees.push(safeRealpath(p.trim()));
      trees.push(resolve(p.trim()));
    }
  };
  if (process.platform === 'win32') {
    const sysDrive = (env.SystemDrive || 'C:').replace(/[\\/]*$/, '') + '\\';
    const windir = env.WINDIR || env.SystemRoot || join(sysDrive, 'Windows');
    add(windir);
    add(join(windir, 'System32'));
    add(env.ProgramFiles || join(sysDrive, 'Program Files'));
    add(env['ProgramFiles(x86)'] || join(sysDrive, 'Program Files (x86)'));
    add(env.ProgramData || join(sysDrive, 'ProgramData'));
    add(env.APPDATA);
    add(env.LOCALAPPDATA);
  } else {
    for (const p of ['/etc', '/bin', '/sbin', '/usr', '/lib', '/lib64', '/var', '/proc', '/sys', '/dev', '/boot', '/root']) {
      add(p);
    }
  }
  return [...new Set(trees)];
}

export function isForbiddenRoadmapDir(dirPath, env = process.env) {
  if (!dirPath || typeof dirPath !== 'string' || !isAbsolute(dirPath.trim())) return true;
  const resolved = resolve(dirPath.trim());
  const real = safeRealpath(resolved);
  // Filesystem root (C:\, D:\, /)
  if (resolved === parsePath(resolved).root || real === parsePath(real).root) return true;
  const exact = getForbiddenExactDirs(env);
  if (exact.has(normalizePathKey(resolved)) || exact.has(normalizePathKey(real))) return true;
  // Option B (S5): Permit strict subdirectories of OS temp dir (for test/temp workspaces)
  // while blocking bare %APPDATA%, %LOCALAPPDATA%, and all other AppData subtrees.
  const tmpReal = safeRealpath(tmpdir());
  const isStrictTempSubdir =
    normalizePathKey(real) !== normalizePathKey(tmpReal) &&
    isPathInside(tmpReal, real);
  if (isStrictTempSubdir) return false;
  for (const sysDir of getForbiddenSubtreeDirs(env)) {
    if (isPathInside(sysDir, real) || isPathInside(sysDir, resolved)) return true;
  }
  return false;
}

function parseRootListEnv(raw) {
  const str = String(raw || '').trim();
  if (!str) return [];
  const sep = process.platform === 'win32' ? /[;,]/ : /[:,]/;
  return str.split(sep).map((s) => s.trim()).filter((s) => s && isAbsolute(s));
}

function parseEnvRoots(env = process.env) {
  return [
    ...parseRootListEnv(env.GCP_ROADMAP_ALLOWED_ROOTS),
    ...parseRootListEnv(env.GCP_WORKSPACE_ROOTS),
  ];
}

function getExplicitAllowlistRoots(dataDir, { extraRoots = [], env = process.env } = {}) {
  const hasExplicitEnv =
    Object.hasOwn(env, 'GCP_ROADMAP_ALLOWED_ROOTS') ||
    Boolean(String(env.GCP_WORKSPACE_ROOTS || '').trim());
  const regPath = getRegistryPath(dataDir);
  const raw = readJsonSafe(regPath, { roots: [], projects: [] });
  const candidates = [
    ...parseEnvRoots(env),
    ...(Array.isArray(extraRoots) ? extraRoots : []),
    ...(Array.isArray(raw?.roots) ? raw.roots : []),
    ...(Array.isArray(raw?.projects) ? raw.projects : []),
  ];
  const valid = new Set();
  for (const c of candidates) {
    if (typeof c !== 'string' || !c.trim() || !isAbsolute(c.trim()) || !existsSync(c.trim())) continue;
    const real = safeRealpath(c.trim());
    if (!isForbiddenRoadmapDir(real, env)) {
      valid.add(real);
    }
  }
  return {
    roots: [...valid],
    hasExplicitAllowlist: hasExplicitEnv || valid.size > 0 || (Array.isArray(extraRoots) && extraRoots.length > 0),
  };
}

export function readRoadmapRegistry(dataDir, { env = process.env } = {}) {
  const regPath = getRegistryPath(dataDir);
  const raw = readJsonSafe(regPath, { roots: [], projects: [] });
  const rootsSet = new Set();
  const projectsSet = new Set();
  for (const r of [...parseEnvRoots(env), ...(Array.isArray(raw?.roots) ? raw.roots : [])]) {
    if (typeof r === 'string' && r.trim() && isAbsolute(r.trim()) && existsSync(r.trim())) {
      const real = safeRealpath(r.trim());
      if (!isForbiddenRoadmapDir(real, env)) {
        rootsSet.add(real);
      }
    }
  }
  for (const p of Array.isArray(raw?.projects) ? raw.projects : []) {
    if (typeof p === 'string' && p.trim() && isAbsolute(p.trim()) && existsSync(p.trim())) {
      const real = safeRealpath(p.trim());
      if (!isForbiddenRoadmapDir(real, env)) {
        projectsSet.add(real);
      }
    }
  }
  return { roots: [...rootsSet], projects: [...projectsSet] };
}

export function registerRoadmapRoot(dataDir, dirPath, { extraRoots = [], env = process.env, requireAllowlist = false } = {}) {
  const raw = String(dirPath || '').trim();
  if (!raw || !isAbsolute(raw)) {
    throw new Error('Directory path must be an absolute path');
  }
  if (raw.includes('..') && /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) {
    throw new Error('Directory path must not contain traversal segments');
  }
  const real = safeRealpath(raw);
  if (!existsSync(real) || !statSync(real).isDirectory()) {
    throw new Error(`Directory does not exist: ${raw}`);
  }
  if (isForbiddenRoadmapDir(raw, env) || isForbiddenRoadmapDir(real, env)) {
    throw new Error('Refusing to register system, drive root, or bare home directory');
  }
  if (isSymlinkPath(raw)) {
    const { roots: allowedForLink } = getExplicitAllowlistRoots(dataDir, { extraRoots, env });
    if (!allowedForLink.some((base) => isPathInside(base, real))) {
      throw new Error('Refusing to register symlink/junction target outside allowed roots');
    }
  }
  const { roots: allowlist, hasExplicitAllowlist } = getExplicitAllowlistRoots(dataDir, { extraRoots, env });
  if (requireAllowlist || hasExplicitAllowlist) {
    const insideAllowed = allowlist.some((base) => isPathInside(base, real));
    if (!insideAllowed) {
      throw new Error('Directory is outside allowed roadmap roots (configure GCP_ROADMAP_ALLOWED_ROOTS or workspaceRoots)');
    }
  }
  const regPath = getRegistryPath(dataDir);
  withFileLockSync(regPath, () => {
    const cur = readJsonSafe(regPath, { roots: [], projects: [] });
    const roots = new Set(Array.isArray(cur?.roots) ? cur.roots : []);
    const projects = new Set(Array.isArray(cur?.projects) ? cur.projects : []);
    const roadmapCandidate = join(real, ROADMAP_FILENAME);
    if (existsSync(roadmapCandidate) && !isSymlinkPath(roadmapCandidate) && isPathInside(real, roadmapCandidate)) {
      projects.add(real);
    } else {
      roots.add(real);
    }
    writeJsonAtomicSync(regPath, { roots: [...roots], projects: [...projects], updatedAtMs: Date.now() });
  });
  return listRoadmaps(dataDir, { extraRoots, env });
}

function scanForRoadmapFiles(roots, explicitProjects) {
  const found = new Map();
  const addFile = (dirPath) => {
    const filePath = join(dirPath, ROADMAP_FILENAME);
    if (!existsSync(filePath) || isSymlinkPath(filePath)) return;
    try {
      if (!statSync(filePath).isFile()) return;
    } catch {
      return;
    }
    const realDir = safeRealpath(dirPath);
    if (!isPathInside(realDir, filePath)) return;
    const key = process.platform === 'win32' ? realDir.toLowerCase() : realDir;
    if (!found.has(key)) {
      found.set(key, { dirPath: realDir, filePath: join(realDir, ROADMAP_FILENAME) });
    }
  };

  for (const p of explicitProjects) {
    addFile(p);
  }

  const walk = (dirPath, depth) => {
    if (found.size >= MAX_ROADMAP_PROJECTS) return;
    addFile(dirPath);
    if (depth >= 2) return;
    let entries = [];
    try {
      entries = readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (SKIP_SCAN_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      walk(join(dirPath, ent.name), depth + 1);
      if (found.size >= MAX_ROADMAP_PROJECTS) return;
    }
  };

  for (const r of roots) {
    walk(r, 0);
  }
  return [...found.values()].sort((a, b) => a.dirPath.localeCompare(b.dirPath));
}

function getAllowedBaseDirs(dataDir, { extraRoots = [], env = process.env } = {}) {
  const reg = readRoadmapRegistry(dataDir, { env });
  const bases = new Set([...reg.roots, ...reg.projects]);
  for (const r of extraRoots || []) {
    if (typeof r === 'string' && r.trim() && isAbsolute(r.trim()) && existsSync(r.trim())) {
      const real = safeRealpath(r.trim());
      if (!isForbiddenRoadmapDir(real, env)) {
        bases.add(real);
      }
    }
  }
  return { roots: [...bases], explicitProjects: reg.projects };
}

function resolveProjectEntry(dataDir, projectId, opts = {}) {
  const list = listRoadmaps(dataDir, opts);
  const needle = String(projectId || '').trim();
  const match =
    list.projects.find((p) => p.projectId === needle) ||
    list.projects.find((p) => p.project.toLowerCase() === needle.toLowerCase());
  if (!match) {
    throw new Error(`Roadmap project not found: ${needle || '(empty)'}`);
  }
  const { roots, explicitProjects } = getAllowedBaseDirs(dataDir, opts);
  const allowed = [...roots, ...explicitProjects].some((base) => isPathInside(base, match.dirPath));
  if (!allowed) {
    throw new Error('Roadmap project path is outside registered roots');
  }
  return match;
}

export function listRoadmaps(dataDir, opts = {}) {
  const { roots, explicitProjects } = getAllowedBaseDirs(dataDir, opts);
  const discovered = scanForRoadmapFiles(roots, explicitProjects);
  const projects = [];
  let latestUpdated = 0;
  for (const entry of discovered) {
    const raw = readJsonSafe(entry.filePath, null);
    if (!raw) continue;
    const doc = normalizeRoadmapDoc(raw, basename(entry.dirPath));
    const summary = computeRoadmapSummary(doc.layers, doc.items);
    let mtimeMs = doc.updatedAtMs;
    try {
      mtimeMs = Math.max(mtimeMs, Math.round(statSync(entry.filePath).mtimeMs));
    } catch {}
    if (mtimeMs > latestUpdated) latestUpdated = mtimeMs;
    projects.push({
      projectId: buildProjectId(entry.dirPath),
      dirPath: entry.dirPath,
      filePath: entry.filePath,
      mtimeMs,
      ...doc,
      summary,
    });
  }
  return {
    ok: true,
    roots,
    projects,
    updatedAtMs: latestUpdated || Date.now(),
  };
}

export function getRoadmapDigest(dataDir, opts = {}) {
  const { roots, explicitProjects } = getAllowedBaseDirs(dataDir, opts);
  const discovered = scanForRoadmapFiles(roots, explicitProjects);
  const parts = discovered.map((e) => {
    try {
      const st = statSync(e.filePath);
      return `${e.filePath}:${Math.round(st.mtimeMs)}:${st.size}`;
    } catch {
      return `${e.filePath}:0:0`;
    }
  });
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

function mutateProjectDoc(dataDir, projectId, mutator, opts = {}) {
  const entry = resolveProjectEntry(dataDir, projectId, opts);
  const filePath = entry.filePath;
  if (isSymlinkPath(filePath) || !isPathInside(entry.dirPath, filePath)) {
    throw new Error('Refusing to write roadmap file outside project root');
  }
  withFileLockSync(filePath, () => {
    const raw = readJsonSafe(filePath, null);
    const doc = normalizeRoadmapDoc(raw, basename(entry.dirPath));
    const next = mutator(doc);
    next.updatedAtMs = Date.now();
    const cleaned = normalizeRoadmapDoc(next, basename(entry.dirPath), next.updatedAtMs);
    writeJsonAtomicSync(filePath, cleaned);
  });
  return listRoadmaps(dataDir, opts);
}

export function upsertRoadmapItem(dataDir, { projectId, item }, opts = {}) {
  if (!item || typeof item !== 'object') {
    throw new Error('Item payload is required');
  }
  const title = cleanSingleLine(item.title ?? '', 80);
  if (!title) {
    throw new Error('Item title is required');
  }
  return mutateProjectDoc(
    dataDir,
    projectId,
    (doc) => {
      const nowMs = Date.now();
      const targetId = cleanSingleLine(item.id ?? '', 48);
      const layers = doc.layers;
      const idx = targetId ? doc.items.findIndex((x) => x.id === targetId) : -1;
      if (idx >= 0) {
        const prev = doc.items[idx];
        const merged = normalizeRoadmapItem(
          {
            ...prev,
            ...item,
            id: prev.id,
            title,
            prompt: item.prompt !== undefined ? item.prompt : (title !== prev.title || item.detail !== prev.detail ? '' : prev.prompt),
            updatedAtMs: nowMs,
          },
          layers,
          nowMs,
        );
        doc.items[idx] = merged;
      } else {
        let newId = targetId || `rm-${createHash('sha1').update(`${Date.now()}:${title}:${Math.random()}`).digest('hex').slice(0, 8)}`;
        const existingIds = new Set(doc.items.map((x) => x.id));
        if (existingIds.has(newId)) {
          newId = `${newId.slice(0, 40)}-${Math.random().toString(36).slice(2, 6)}`;
        }
        const created = normalizeRoadmapItem({ ...item, id: newId, title, updatedAtMs: nowMs }, layers, nowMs);
        if (doc.items.length >= MAX_ROADMAP_ITEMS) {
          throw new Error(`Maximum ${MAX_ROADMAP_ITEMS} roadmap items reached`);
        }
        doc.items.push(created);
      }
      return doc;
    },
    opts,
  );
}

export function setRoadmapItemStatus(dataDir, { projectId, id, status }, opts = {}) {
  const targetId = cleanSingleLine(id, 48);
  if (!targetId) throw new Error('Item id is required');
  const nextStatus = normalizeStatus(status);
  return mutateProjectDoc(
    dataDir,
    projectId,
    (doc) => {
      const item = doc.items.find((x) => x.id === targetId);
      if (!item) throw new Error(`Item not found: ${targetId}`);
      item.status = nextStatus;
      item.updatedAtMs = Date.now();
      return doc;
    },
    opts,
  );
}

export function deleteRoadmapItem(dataDir, { projectId, id }, opts = {}) {
  const targetId = cleanSingleLine(id, 48);
  if (!targetId) throw new Error('Item id is required');
  return mutateProjectDoc(
    dataDir,
    projectId,
    (doc) => {
      const before = doc.items.length;
      doc.items = doc.items.filter((x) => x.id !== targetId);
      if (doc.items.length === before) throw new Error(`Item not found: ${targetId}`);
      return doc;
    },
    opts,
  );
}

const STATUS_BADGE = {
  done: '[x]',
  doing: '[~]',
  blocked: '[!]',
  todo: '[ ]',
};

const SOURCE_LABEL = {
  public: '公开数据',
  field: '实地踩点',
  design: '设计/研发',
};

export function renderRoadmapMarkdown(project) {
  const sum = project.summary || computeRoadmapSummary(project.layers || [], project.items || []);
  const lines = [
    `# ${project.name}`,
    '',
    `> 只读快照：由 \`.feature-roadmap.json\` 自动导出，请勿直接编辑本文件；修改请通过 Gemini Cat「项目功能清单」或直接编辑 \`.feature-roadmap.json\`。`,
    '',
  ];
  if (project.storyline) lines.push(`- **范围与叙事**：${project.storyline}`);
  if (project.uiDirection) lines.push(`- **UI 风格方向**：${project.uiDirection}`);
  lines.push(`- **总体进度**：${sum.done}/${sum.total} 已完成（${sum.pct}%） · 进行中 ${sum.doing} · 阻塞 ${sum.blocked} · 待做 ${sum.todo}`);
  lines.push('');

  for (const layer of project.layers || []) {
    const ls = sum.byLayer?.[layer.id] || { done: 0, total: 0, pct: 0 };
    lines.push(`## ${layer.label}（${ls.done}/${ls.total} · ${ls.pct}%）`);
    lines.push('');
    const group = (project.items || []).filter((it) => it.layer === layer.id);
    if (group.length === 0) {
      lines.push('_（暂无条目）_');
      lines.push('');
      continue;
    }
    for (const it of group) {
      const tags = [`P${Math.max(0, (it.priority || 2) - 1)}`];
      if (it.dataSource && SOURCE_LABEL[it.dataSource]) tags.push(SOURCE_LABEL[it.dataSource]);
      if (it.target) tags.push(`\`${it.target}\``);
      const statusSuffix = it.status === 'doing' ? ' · 进行中' : it.status === 'blocked' ? ' · 阻塞' : '';
      lines.push(`- ${STATUS_BADGE[it.status] || '[ ]'} **${it.title}**（${tags.join(' · ')}${statusSuffix}）`);
      if (it.detail) {
        lines.push(`  - ${it.detail}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function exportRoadmapMarkdown(dataDir, { projectId, outName = ROADMAP_MD_FILENAME }, opts = {}) {
  const entry = resolveProjectEntry(dataDir, projectId, opts);
  const rawName = String(outName || ROADMAP_MD_FILENAME).trim();
  if (rawName.includes('/') || rawName.includes('\\') || rawName.includes('..') || !/^[A-Za-z0-9._-]+\.md$/i.test(rawName)) {
    throw new Error('Export filename must be a simple .md filename');
  }
  const safeName = rawName;
  const outPath = join(entry.dirPath, safeName);
  if (isSymlinkPath(outPath) || !isPathInside(entry.dirPath, outPath)) {
    throw new Error('Invalid export path');
  }
  const markdown = renderRoadmapMarkdown(entry);
  writeFileAtomicSync(outPath, markdown, 'utf8');
  return { ok: true, projectId: entry.projectId, path: outPath, filename: safeName };
}
