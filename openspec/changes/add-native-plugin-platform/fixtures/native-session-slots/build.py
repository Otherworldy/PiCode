"""Build the Windows session slot acceptance ZIP using Python's standard library."""

import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo


def entry(contribution_id, slot, title):
    return {
        "id": contribution_id,
        "kind": "ui",
        "version": 1,
        "slot": slot,
        "scope": "session",
        "renderer": "native",
        "title": title,
        "runner": "ui/main.mjs",
        "capabilities": ["session.panel.view", "session.panel.run"],
        "actions": [{
            "id": "record",
            "title": "验收记录",
            "access": "write",
            "gesture": True,
            "requires": ["session.panel.run"],
        }],
        "view": {"type": "button", "action": "record", "title": "验收记录"},
    }


def capsule_manifest():
    def static_entry(contribution_id, slot, title, text):
        return {
            "id": contribution_id,
            "kind": "ui",
            "version": 1,
            "slot": slot,
            "scope": "session",
            "renderer": "native",
            "title": title,
            "capabilities": ["session.panel.view"],
            "view": {"type": "text", "text": text},
        }

    capsule_entry = static_entry(
        "capsule-entry", "session.capsule.entry", "ZIP 胶囊旧入口", "点击打开绑定正文。"
    )
    capsule_entry["bodyContributionId"] = "capsule-body"
    runner_section = entry("section-runner", "session.capsule.section", "ZIP 自动动作区块")
    runner_section["runner"] = "ui/capsule.mjs"
    runner_section["actions"][0]["title"] = "记录胶囊区块动作"
    runner_section["view"]["title"] = "记录胶囊区块动作"
    capsule_body = entry("capsule-body", "session.capsule.body", "ZIP 胶囊旧正文")
    capsule_body["runner"] = "ui/capsule.mjs"
    capsule_body["actions"][0].update(id="record-body", title="记录旧正文动作")
    capsule_body["view"] = {
        "type": "list",
        "items": [
            {"type": "text", "text": "ZIP 旧入口只打开这段绑定正文。"},
            {"type": "button", "action": "record-body", "title": "记录旧正文动作"},
        ],
    }
    return {
        "name": "native-capsule-section-probe",
        "version": "1.0.0",
        "description": "No-MCP capsule section and entry/body regression fixture",
        "contributions": {
            "schemaVersion": 1,
            "entries": [
                static_entry("section-static", "session.capsule.section", "ZIP 自动静态区块", "ZIP 静态区块已自动挂载。"),
                runner_section,
                capsule_entry,
                capsule_body,
            ],
        },
    }


def history_manifest():
    """3.3 历史失效通知：声明订阅 + `session.read`，动作只用来打开面板。

    订阅本身不授予任何读取：动作 `requires` 里的 `session.read` 才是读授权，
    事件只回答“这个会话的历史变过”，插件随后自行重新查询。
    """
    return {
        "name": "native-history-updates-probe",
        "version": "1.0.0",
        "description": "No-MCP session history update fixture",
        "contributions": {
            "schemaVersion": 1,
            "entries": [{
                "id": "history",
                "kind": "ui",
                "version": 1,
                "slot": "session.panel",
                "scope": "session",
                "renderer": "native",
                "title": "ZIP 历史失效",
                "runner": "ui/history.mjs",
                "capabilities": [
                    "session.panel.view",
                    "session.panel.run",
                    "session.read",
                ],
                "subscriptions": ["session.history.changed"],
                # 面板的 runner 契约只接受“写 + 真实手势 + session.panel.run”的动作；
                # 读授权作为追加项签发，重新查询仍走既有 `session.read`。
                "actions": [{
                    "id": "record",
                    "title": "记录并读取验收历史",
                    "access": "write",
                    "gesture": True,
                    "requires": ["session.panel.run", "session.read"],
                }],
                "view": {"type": "button", "action": "record", "title": "记录并读取验收历史"},
            }],
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--capsule", action="store_true", help="Build the capsule 2.1 fixture")
    parser.add_argument("--history", action="store_true", help="Build the history update fixture")
    args = parser.parse_args()
    manifest = {
        "name": "native-session-slots-probe",
        "version": "1.0.1",
        "description": "No-MCP session header and composer toolbar fixture",
        "contributions": {
            "schemaVersion": 1,
            "entries": [
                entry("header", "session.header", "ZIP 验收页头"),
                entry("toolbar", "session.composer.toolbar", "ZIP 验收输入工具栏"),
            ],
        },
    }
    runner_name = "capsule.mjs" if args.capsule else "main.mjs"
    if args.history:
        runner_name = "history.mjs"
    runner = Path(__file__).with_name(runner_name).read_text(encoding="utf-8")
    if args.capsule:
        manifest = capsule_manifest()
    if args.history:
        manifest = history_manifest()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output, "w") as archive:
        archive.writestr(
            ZipInfo(".picode-plugin/plugin.json"),
            json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
        )
        archive.writestr(ZipInfo(f"ui/{runner_name}"), runner.encode("utf-8"))


if __name__ == "__main__":
    main()
