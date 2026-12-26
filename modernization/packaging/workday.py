#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Stage the pinned macOS runtime and a self-contained Workday tour."""
import hashlib
import json
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path
from urllib.parse import unquote

from workday_runtime import verify_runtime

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = "d9c282e386ab3bf0cc0e6a4a14b7b1321e311d6f395ea33de64d6fd70a4ac8c1"


def runtime(archive, app):
    if hashlib.sha256(archive.read_bytes()).hexdigest() != RUNTIME:
        raise SystemExit("Expected the unmodified NeuralChroma 1.5.3 macOS arm64 release tarball")
    with tarfile.open(archive, "r:gz") as package:
        for member in package:
            path = Path(member.name)
            if not member.isfile() or path.name.startswith(".") or path.suffix != ".dylib":
                continue
            rel = path.relative_to("NeuralChroma.app/Contents")
            if str(rel.parent) not in ("Frameworks", "Resources/gegl-modules", "Resources/babl-modules"):
                continue
            # Rebuild all GIMP libraries, executables and application resources ourselves.
            if rel.name.startswith("libgimp"):
                continue
            target = app / "Contents" / rel
            target.parent.mkdir(exist_ok=True, parents=True)
            with package.extractfile(member) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            target.chmod(0o755)


def tour(app, revision, build):
    directory = app.parent
    config = json.loads((ROOT / "desktop/src-tauri/tauri.workday.conf.json").read_text())
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if (info["CFBundleIdentifier"] != config["identifier"] or
            info["CFBundleName"] != config["productName"] or
            info["CFBundleShortVersionString"] != config["version"].split("-")[0]):
        raise SystemExit("Workday bundle identity mismatch")
    fixtures = ROOT / "fixtures"
    shutil.copytree(fixtures / "workday", directory, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".DS_Store"))
    for name in ("NeuralChroma Inks.abr", "Split Ink.ncpack.json"):
        shutil.copyfile(fixtures / name, directory / name)
    guide = "photoshop-workflow-coverage.md"
    start = directory / "Start-Here.md"
    start.write_text(start.read_text().replace("../../" + guide, guide))
    content = (ROOT / guide).read_text().split("- [Native regression cases]")[0].rstrip()
    content = content.replace("fixtures/NeuralChroma%20Inks.abr", "NeuralChroma%20Inks.abr")
    (directory / guide).write_text(content + "\n\nThe source guide lists implementation and test files for revision " + revision + ".\n")
    for doc in directory.glob("*.md"):
        for url in re.findall(r"\]\(([^)]+)\)", doc.read_text()):
            if url.startswith(("https://", "http://", "#")):
                continue
            target = (directory / unquote(url)).resolve()
            if not target.is_relative_to(directory.resolve()) or not target.exists():
                raise SystemExit(f"Broken tour link in {doc.name} to {url}")
    manifest = {
        "revision": revision,
        "version": config["version"],
        "identifier": config["identifier"],
        "minimumMacOS": info["LSMinimumSystemVersion"],
        "runtimeArchiveSHA256": RUNTIME,
        "dependencies": verify_runtime(app, build),
        "tools": {tool: subprocess.check_output([tool, "--version"], text=True, cwd=ROOT / "desktop").strip()
                  for tool in ("rustc", "node", "pnpm", "meson")},
        "sdk": subprocess.check_output(["xcrun", "--show-sdk-version"], text=True).strip(),
        "files": {str(p.relative_to(directory)): hashlib.sha256(p.read_bytes()).hexdigest()
                  for p in sorted(directory.rglob("*")) if p.is_file() and not p.is_symlink()},
    }
    (directory / "Build.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    if sys.argv[1] == "runtime":
        runtime(Path(sys.argv[2]), Path(sys.argv[3]))
    elif sys.argv[1] == "tour":
        tour(Path(sys.argv[2]), sys.argv[3], Path(sys.argv[4]))
    else:
        raise SystemExit("Use runtime or tour")
