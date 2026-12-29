import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ROADMAP_FILENAME,
  computeRoadmapSummary,
  deleteRoadmapItem,
  exportRoadmapMarkdown,
  listRoadmaps,
  normalizeRoadmapDoc,
  registerRoadmapRoot,
  setRoadmapItemStatus,
  upsertRoadmapItem,
} from '../sidecar/featureRoadmap.mjs';
import { startSidecarServer } from '../sidecar/server.mjs';
import { loadOverlayAssets } from '../sidecar/nativeOverlayHost.mjs';

function makeTempWorkspace() {
  const base = mkdtempSync(join(tmpdir(), 'gcp-roadmap-test-'));
  const dataDir = join(base, 'plugin-data');
  const wsDir = join(base, 'ws');
  const projDir = join(wsDir, 'CTB');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(projDir, { recursive: true });
  writeFileSync(
    join(projDir, ROADMAP_FILENAME),
    JSON.stringify({
      version: 1,
      project: 'CTB',
      name: 'CTB Demo',
      storyline: '单山做精',
      uiDirection: '苹果地图毛玻璃',
      layers: [
        { id: 'data', label: '数据来源层', labelEn: 'Data Sources' },
        { id: 'feature', label: '功能层', labelEn: 'Features' },
      ],
      items: [
        { id: 'd1', layer: 'data', status: 'todo', priority: 1, dataSource: 'public', title: '收集公开底图' },
        { id: 'f1', layer: 'feature', status: 'doing', priority: 2, dataSource: 'field', title: '踩点轨迹导出' },
      ],
    }),
    'utf8',
  );
  return { base, dataDir, wsDir, projDir };
}

test('featureRoadmap CRUD, summary, export, and path-boundary guards', () => {
  const { base, dataDir, wsDir, projDir } = makeTempWorkspace();
  try {
    const reg = registerRoadmapRoot(dataDir, wsDir);
    assert.equal(reg.projects.length, 1);
    const proj = reg.projects[0];
    assert.equal(proj.project, 'CTB');
    assert.equal(proj.summary.total, 2);
    assert.equal(proj.summary.todo, 1);
    assert.equal(proj.summary.doing, 1);
    assert.equal(proj.summary.done, 0);

    const added = upsertRoadmapItem(dataDir, {
      projectId: proj.projectId,
      item: { title: 'UI 抽屉', layer: 'ui', status: 'todo', priority: 1, dataSource: 'design', detail: '三段式' },
    });
    const p2 = added.projects[0];
    assert.equal(p2.summary.total, 3);
    assert.ok(p2.layers.some((l) => l.id === 'ui'));
    const addedItem = p2.items.find((x) => x.title === 'UI 抽屉');
    assert.ok(addedItem);

    const toggled = setRoadmapItemStatus(dataDir, { projectId: proj.projectId, id: addedItem.id, status: 'done' });
    assert.equal(toggled.projects[0].summary.done, 1);
    assert.equal(toggled.projects[0].summary.pct, 33);

    const edited = upsertRoadmapItem(dataDir, {
      projectId: proj.projectId,
      item: { id: addedItem.id, title: 'UI 三段抽屉', layer: 'ui', status: 'done', priority: 2, dataSource: 'design' },
    });
    assert.ok(edited.projects[0].items.some((x) => x.id === addedItem.id && x.title === 'UI 三段抽屉'));

    assert.throws(() => exportRoadmapMarkdown(dataDir, { projectId: proj.projectId, outName: '../evil.md' }));
    const exp = exportRoadmapMarkdown(dataDir, { projectId: proj.projectId });
    assert.equal(exp.ok, true);
    const md = readFileSync(join(projDir, 'ROADMAP.md'), 'utf8');
    assert.match(md, /CTB Demo/);
    assert.match(md, /\[x\] \*\*UI 三段抽屉\*\*/);
    assert.match(md, /\[~\] \*\*踩点轨迹导出\*\*/);

    const deleted = deleteRoadmapItem(dataDir, { projectId: proj.projectId, id: addedItem.id });
    assert.equal(deleted.projects[0].summary.total, 2);

    const norm = normalizeRoadmapDoc({ items: [{ title: 't', status: 'in_progress', priority: 9, dataSource: 'invalid' }] });
    assert.equal(norm.items[0].status, 'doing');
    assert.equal(norm.items[0].priority, 3);
    assert.equal(norm.items[0].dataSource, '');
    assert.equal(computeRoadmapSummary(norm.layers, norm.items).doing, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('Sidecar /api/roadmap endpoints enforce auth and persist updates', async () => {
  const { base, dataDir, wsDir, projDir } = makeTempWorkspace();
  const server = await startSidecarServer({
    port: 0,
    token: 'rm-secret-tok',
    dataDir,
    workspaceRoots: [wsDir],
    enableGlobalKeyMonitor: false,
    enableTaskWatcher: false,
    enableOwnerStyleWatcher: false,
    enableNativeOverlay: false,
  });
  try {
    const api = `http://127.0.0.1:${server.port}`;
    const unauth = await fetch(`${api}/api/roadmap`);
    assert.equal(unauth.status, 401);

    const headers = { 'X-Sidecar-Token': 'rm-secret-tok', 'Content-Type': 'application/json' };
    const r0 = await fetch(`${api}/api/roadmap`, { headers }).then((r) => r.json());
    assert.equal(r0.ok, true);
    assert.equal(r0.projects.length, 1);
    const pid = r0.projects[0].projectId;

    const r1 = await fetch(`${api}/api/roadmap/item/status`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: pid, id: 'd1', status: 'done' }),
    }).then((r) => r.json());
    assert.equal(r1.projects[0].summary.done, 1);

    const r2 = await fetch(`${api}/api/roadmap/item/upsert`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: pid, item: { title: '离线缓存提示', layer: 'feature', status: 'todo', priority: 1 } }),
    }).then((r) => r.json());
    assert.equal(r2.projects[0].summary.total, 3);
    const newId = r2.projects[0].items.find((x) => x.title === '离线缓存提示').id;

    const r3 = await fetch(`${api}/api/roadmap/export-md`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: pid }),
    }).then((r) => r.json());
    assert.equal(r3.ok, true);
    assert.ok(existsSync(join(projDir, 'ROADMAP.md')));

    const r4 = await fetch(`${api}/api/roadmap/item/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: pid, id: newId }),
    }).then((r) => r.json());
    assert.equal(r4.projects[0].summary.total, 2);

    const bad = await fetch(`${api}/api/roadmap/item/delete`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ projectId: 'no-such-proj', id: 'd1' }),
    });
    assert.equal(bad.status, 400);

    const assets = loadOverlayAssets(join(process.cwd(), 'media'));
    assert.match(assets.overlayPartsSrc, /createRoadmapUi/);
    assert.ok(assets.menuSpec.root.some((e) => e.id === 'roadmap'));
    assert.ok(listRoadmaps(dataDir, { extraRoots: [wsDir] }).projects.length === 1);
  } finally {
    await server.close();
    rmSync(base, { recursive: true, force: true });
  }
});
