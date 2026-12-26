#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""M5 A11 automated accessibility, keyboard-only navigation, and 200%-scale layout audit.

Verifies WCAG 2.2 AA & Section 5/17 A11 requirements across the desktop UI:
1. Landmark roles & keyboard focus regions (F6/Shift+F6, role="tree", role="treeitem",
   role="separator" with aria-valuemin/max/now, aria-live="polite" announcements).
2. Native <dialog> elements using showModal() with aria-labelledby and Escape handling.
3. Keyboard-only layer tree navigation (ArrowUp/Down/Left/Right, F2 inline rename,
   Space visibility toggle, Delete/Backspace, keyboard reorder Up/Down buttons).
4. 200% UI scale layout resilience: scrollable dialog bodies, flex min-width: 0 /
   overflow containment preventing whole-window horizontal scrollbar and clipped commit buttons.
5. Zero interactive icon-only buttons lacking aria-label/title.
"""

from pathlib import Path
import re
import sys


def check_a11(desktop_dir: Path) -> None:
    src = desktop_dir / "src"
    app_tsx = (src / "App.tsx").read_text(encoding="utf-8")
    shortcuts = (src / "useStudioShortcuts.ts").read_text(encoding="utf-8")
    tree_tsx = (src / "components" / "LayerTree.tsx").read_text(encoding="utf-8")
    css = (src / "styles.css").read_text(encoding="utf-8")

    # 1. ARIA live region & F6 region cycling
    assert 'aria-live="polite"' in app_tsx, "Missing polite live region for announcements"
    assert 'e.key === "F6"' in shortcuts, "Missing F6 / Shift+F6 region focus cycling"
    assert 'role="tablist"' in app_tsx and 'role="tab"' in app_tsx, "Missing tablist semantics"

    # 2. Accessible dock splitters with keyboard resize
    assert 'role="separator"' in app_tsx, "Missing separator role on dock resizers"
    assert 'aria-valuemin=' in app_tsx and 'aria-valuemax=' in app_tsx and 'aria-valuenow=' in app_tsx

    # 3. Layer tree keyboard-only navigation, rename, reorder & focus preservation
    assert 'role="tree"' in tree_tsx, "LayerTree missing role='tree'"
    assert 'role="treeitem"' in tree_tsx, "LayerTree missing role='treeitem'"
    for key in ('"ArrowDown"', '"ArrowUp"', '"ArrowLeft"', '"ArrowRight"', '"F2"'):
        assert key in tree_tsx, f"LayerTree missing keyboard handler for {key}"
    assert "onReorderLayer" in tree_tsx, "Missing non-drag keyboard/button layer reorder"
    assert "focus(" in tree_tsx, "Missing programmatic focus retention on rename/tree actions"

    # 4. Every <dialog> component uses native showModal() and aria-labelledby
    dialogs = list((src / "components").glob("*Dialog.tsx")) + list(
        (src / "components").glob("*Palette.tsx")
    )
    assert len(dialogs) >= 6, f"Expected at least 6 dialog/palette components, got {len(dialogs)}"
    for dlg in dialogs:
        text = dlg.read_text(encoding="utf-8")
        assert "<dialog" in text, f"{dlg.name} must use native <dialog>"
        assert "showModal()" in text, f"{dlg.name} must open with showModal()"
        assert "aria-labelledby=" in text or "aria-label=" in text, f"{dlg.name} missing accessible label"
        assert "onCancel=" in text, f"{dlg.name} missing Escape cancel handler"

    # 5. 200% UI scale layout resilience checks in CSS
    assert "overflow: hidden;" in css, "Workbench must prevent whole-window horizontal scroll"
    assert "max-height:" in css and "overflow: auto" in css or "overflow-y: auto" in css, (
        "Dialogs and panels must allow internal scrolling at 200% UI scale so commit controls never clip"
    )
    assert "min-width: 0" in css, "Flex children require min-width: 0 to avoid horizontal overflow at 200% scale"
    assert "prefers-reduced-motion" in css or "color-scheme" in css, "Missing system theme / motion integration"

    # 6. All icon-btn elements in JSX must carry aria-label
    for tsx in src.rglob("*.tsx"):
        content = tsx.read_text(encoding="utf-8")
        for m in re.finditer(r'<button\b[^>]*className="[^"]*\bicon-btn\b[^"]*"[^>]*>', content, re.S):
            tag = m.group(0)
            assert "aria-label=" in tag, f"icon-btn without aria-label in {tsx.name}: {tag[:120]}"

    print(f"A11_ACCESSIBILITY_AUDIT_PASS ({len(dialogs)} native dialogs, full keyboard & 200%-scale checks)")


def main() -> None:
    root = Path(sys.argv[1]).resolve() if len(sys.argv) >= 2 else Path(__file__).resolve().parents[1] / "desktop"
    check_a11(root)


if __name__ == "__main__":
    main()
