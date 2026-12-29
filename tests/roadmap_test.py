"""Unit tests for desktop/pet_roadmap.py."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DESKTOP_DIR = PLUGIN_ROOT / "desktop"
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))

from PyQt6.QtWidgets import QApplication  # noqa: E402

from pet_roadmap import (  # noqa: E402
    ROADMAP_FILENAME,
    FeatureRoadmapStore,
    RoadmapPopup,
    render_roadmap_markdown,
)


class RoadmapStoreAndPopupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._app = QApplication.instance() or QApplication([])

    def _make_workspace(self, tmp: Path) -> tuple[Path, Path, Path]:
        data_dir = tmp / "data"
        ws_dir = tmp / "ws"
        proj_dir = ws_dir / "CTB"
        data_dir.mkdir(parents=True, exist_ok=True)
        proj_dir.mkdir(parents=True, exist_ok=True)
        (proj_dir / ROADMAP_FILENAME).write_text(
            json.dumps({
                "version": 1,
                "project": "CTB",
                "name": "CTB · 单山徒步",
                "storyline": "单山做精",
                "uiDirection": "苹果地图毛玻璃",
                "layers": [
                    {"id": "data", "label": "数据来源层", "labelEn": "Data Sources"},
                    {"id": "feature", "label": "功能层", "labelEn": "Features"},
                ],
                "items": [
                    {"id": "d1", "layer": "data", "status": "todo", "priority": 1, "dataSource": "public", "title": "公开底图收集"},
                    {"id": "f1", "layer": "feature", "status": "doing", "priority": 2, "dataSource": "field", "title": "踩点轨迹导入"},
                ],
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        return data_dir, ws_dir, proj_dir

    def test_offline_crud_and_export(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            data_dir, ws_dir, proj_dir = self._make_workspace(Path(raw))
            store = FeatureRoadmapStore(data_dir=data_dir, sidecar_url="http://127.0.0.1:1")
            reg = store.register_root(str(ws_dir))
            self.assertEqual(len(reg["projects"]), 1)
            pid = reg["projects"][0]["projectId"]
            self.assertEqual(store.menu_count_suffix(), " (0/2)")

            upd = store.upsert_item(pid, {"title": "海拔剖面", "layer": "feature", "status": "todo", "priority": 1, "dataSource": "design"})
            self.assertEqual(upd["projects"][0]["summary"]["total"], 3)
            nid = next(x["id"] for x in upd["projects"][0]["items"] if x["title"] == "海拔剖面")

            done = store.set_status(pid, nid, "done")
            self.assertEqual(done["projects"][0]["summary"]["done"], 1)
            self.assertEqual(store.menu_count_suffix(), " (1/3)")

            exp = store.export_md(pid)
            self.assertTrue(exp["ok"])
            md = (proj_dir / "ROADMAP.md").read_text(encoding="utf-8")
            self.assertIn("[x] **海拔剖面**", md)
            self.assertIn("CTB · 单山徒步", render_roadmap_markdown(done["projects"][0]))

            deleted = store.delete_item(pid, nid)
            self.assertEqual(deleted["projects"][0]["summary"]["total"], 2)

    def test_popup_builds_and_switches_tabs(self) -> None:
        with tempfile.TemporaryDirectory() as raw:
            data_dir, ws_dir, _proj_dir = self._make_workspace(Path(raw))
            (data_dir / "incomplete-tasks.json").write_text(
                json.dumps({"items": [{"id": "t1", "title": "示例未完任务"}]}, ensure_ascii=False),
                encoding="utf-8",
            )
            store = FeatureRoadmapStore(data_dir=data_dir, sidecar_url="http://127.0.0.1:1")
            store.register_root(str(ws_dir))
            popup = RoadmapPopup(store, language="zh")
            popup.refresh(language="zh", fetch=False)
            self.assertIn("清单 (0/2)", popup._tab_rm_btn.text())
            self.assertIn("待改 (1)", popup._tab_todo_btn.text())
            popup._switch_tab("todo")
            self.assertFalse(popup._add_btn.isEnabled())
            popup._switch_tab("roadmap")
            self.assertTrue(popup._add_btn.isEnabled())
            popup.close()


if __name__ == "__main__":
    unittest.main()
