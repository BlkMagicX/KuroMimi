#!/usr/bin/env python3
"""Antigravity lifecycle hook for KuroMimi.

Enforces:
1. SessionStart / PreInvocation: injects KuroMimi experiment bindings, mainline theory
   documents, experiment rename rebinds, and cited published evidence into bound
   conversations.
2. PreToolUse: hard-blocks all tool calls in read-only mainline theory conversations
   (@mainline-*), and protects core/mainline.md and .explore/ from direct file edits.
"""

from __future__ import annotations

import os
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
if str(PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(PLUGIN_ROOT))


def _is_protected_path(raw: str) -> bool:
    if not isinstance(raw, str) or not raw:
        return False
    norm = raw.replace("\\", "/")
    parts = [p for p in norm.split("/") if p]
    if ".explore" in parts:
        return True
    if len(parts) >= 2 and parts[-2] == "core" and parts[-1] == "mainline.md":
        return True
    return False


def handle(payload: dict) -> dict:
    event = payload.get("hookEventName") or ""
    conv_id = payload.get("conversationId") or ""

    if os.environ.get("KUROMIMI_ANALYSIS_ONLY") == "1":
        return {"decision":"deny", "reason":"Independent read-only classification"} if event=="PreToolUse" else {}

    from core import chats

    if event in ("SessionStart", "PreInvocation"):
        if not conv_id:
            return {}
        if event == "PreInvocation" and int(payload.get("invocationNum") or 0) > 0:
            return {}
        items = chats.pop_injections_for_conversation(conv_id)
        if not items:
            return {}
        steps = [
            {"systemMessage": {"systemMessage": item["payload"]}}
            for item in items
            if item.get("payload")
        ]
        return {"injectSteps": steps} if steps else {}

    if event == "PreToolUse":
        if conv_id and chats.bound_theory(conv_id):
            return {
                "decision": "deny",
                "reason": "主线对话只读，禁止调用工具、修改文件或执行实验。请前往 KuroMimi 实验栏。",
            }
        tool_call = payload.get("toolCall") or {}
        tool_name = str(tool_call.get("name") or "")
        args = tool_call.get("args") or {}
        if tool_name in ("write_file", "edit_file", "replace_file_content", "multi_replace_file_content"):
            for key in ("Path", "path", "TargetFile", "target_file"):
                if _is_protected_path(args.get(key, "")):
                    return {
                        "decision": "deny",
                        "reason": "主线只由探索页管理，不能直接写入或在 core 中创建副本。",
                    }
        # Desktop requires an explicit decision even when the CLI accepts {}.
        return {"decision": "allow"}

    return {}


def main() -> None:
    payload = {}
    try:
        payload = json.load(sys.stdin)
        if not isinstance(payload, dict):
            raise ValueError("Invalid event")
        result = handle(payload)
    except Exception as exc:
        # Never echo hook inputs, paths, commands or chat content.
        if isinstance(payload, dict) and payload.get("hookEventName") in ("SessionStart", "PreInvocation"):
            result = {}
        else:
            result = {"decision": "deny", "reason": f"KuroMimi 无法检查工具权限（{type(exc).__name__}），请检查插件安装和对话索引。"}
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
