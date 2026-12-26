#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject packages that silently exceed the advertised deployment target."""
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TARGET = (15, 0, 0)
MAGIC = {bytes.fromhex(code) for code in ("feedface", "feedfacf", "cafebabe", "cafebabf")}
MAGIC |= {code[::-1] for code in MAGIC}


def versions(text):
    # sdk is the build SDK, not a deployment requirement.
    for block in text.split("Load command "):
        if "cmd LC_BUILD_VERSION" in block:
            key = "minos"
        elif "cmd LC_VERSION_MIN_MACOSX" in block:
            key = "version"
        else:
            continue
        match = re.search(rf"^\s*{key}\s+(\d+(?:\.\d+){{0,2}})\s*$", block, re.M)
        if not match:
            raise ValueError("Unrecognized Mach-O deployment target")
        yield tuple((list(map(int, match[1].split("."))) + [0, 0])[:3])


def verify(app):
    contents = app / "Contents"
    def check(path):
        with path.open("rb") as f:
            if f.read(4) not in MAGIC:
                if path.suffix == ".dylib" or path.parent == contents / "MacOS":
                    return f"{path.name} is not a Mach-O binary"
                return
        text = subprocess.check_output(["otool", "-arch", "all", "-l", path], text=True)
        floor = max(versions(text), default=None)
        if not floor or floor > TARGET:
            version = ".".join(map(str, floor)) if floor else "unknown"
            return f"{path.relative_to(contents)} requires macOS {version}"
        for dep in re.findall(r"^\s*name (.+?) \(offset \d+\)", text, re.M):
            if dep.startswith(("/opt/", "/usr/local/", "/private/", "/Users/")):
                return f"{path.name} depends on {dep}"
            if dep.startswith("@rpath/") and not (contents / "Frameworks" / dep[7:]).exists():
                return f"{path.name} missing {dep}"
    for name in ("gimp-next-worker", "gimp-next-desktop"):
        if not (contents / "MacOS" / name).is_file():
            raise SystemExit(f"Missing executable {name}")
    files = [p for p in contents.rglob("*") if p.is_file() and not p.is_symlink()]
    with ThreadPoolExecutor(max_workers=6) as pool:
        failures = [problem for problem in pool.map(check, files) if problem]
    if failures:
        raise SystemExit("Bundle fails the macOS 15.0 release gate\n" + "\n".join(failures))


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
    print("15.0")
