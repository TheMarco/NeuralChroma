# SPDX-License-Identifier: GPL-3.0-or-later
"""Fail a Workday package on unreviewed SDK drift or unloadable modules."""
import ctypes
import json
import os
import re
import subprocess
from pathlib import Path

# Mach-O current versions are not upstream version strings. Only these
# exact, tested older-development/newer-runtime combinations may differ.
PAIRS = {
    **{f"lib{name}-1.0.0.dylib": (name, "1.58.2", "5801.2.0", "5901.0.0")
       for name in ("pango", "pangocairo", "pangoft2")},
    "libarchive.13.dylib": ("libarchive", "3.8.10", "22.10.0", "22.11.0"),
}


def links(binary):
    output = subprocess.check_output(["otool", "-arch", "arm64", "-L", binary], text=True)
    return dict(re.findall(r"@rpath/(\S+) \(compatibility version [^,]+, current version ([0-9.]+)", output))


def check_pair(name, linked, shipped, headers):
    if linked == shipped:
        return
    pair = PAIRS.get(name)
    if pair and (headers.get(pair[0]), linked, shipped) == pair[1:]:
        return
    raise SystemExit(f"Unreviewed dependency {name}: linked {linked}, packaged {shipped}")


def load_modules(contents):
    # dlopen each module with immediate binding. Checking the worker's
    # startup alone misses optional operations and CPU-specific extensions.
    result = {}
    include = subprocess.check_output(["pkg-config", "--variable=includedir", "gegl-0.4"], text=True).strip()
    plugin = Path(include) / "gegl-0.4/gegl-plugin.h"
    abi = int(re.search(r"#define\s+GEGL_MODULE_ABI_VERSION\s+(\w+)", plugin.read_text())[1], 0)
    for family, count in (("gegl", 27), ("babl", 30)):
        modules = sorted((contents / f"Resources/{family}-modules").glob("*.dylib"))
        if len(modules) != count:
            raise SystemExit(f"Expected {count} pinned {family} modules, found {len(modules)}")
        for path in modules:
            module = ctypes.CDLL(str(path), mode=os.RTLD_NOW | os.RTLD_LOCAL)
            if family == "gegl":
                module.gegl_module_query.argtypes = [ctypes.c_void_p]
                module.gegl_module_query.restype = ctypes.POINTER(ctypes.c_uint32)
                if module.gegl_module_query(None)[0] != abi or not module.gegl_module_register:
                    raise SystemExit(f"Invalid GEGL module ABI in {path}")
            elif not module.init:
                raise SystemExit(f"Missing babl entry point in {path}")
        result[family] = [path.name for path in modules]
    return {"geglModuleABI": abi, "loaded": result}


def verify_runtime(app, build):
    contents = (app / "Contents").resolve()
    deps = json.loads((build / "meson-info/intro-dependencies.json").read_text())
    headers = {d["name"]: d["version"] for d in deps if d.get("version") not in ("unknown", None)}
    # Detect a stale Meson cache after a package manager upgrade.
    for name in ("gegl-0.4", "babl-0.1", "glib-2.0", "pango", "pangocairo", "pangoft2", "libarchive"):
        version = subprocess.check_output(["pkg-config", "--modversion", name], text=True).strip()
        if headers.get(name) != version:
            raise SystemExit(f"Reconfigure the build for {name}: Meson {headers.get(name)}, installed {version}")
    frameworks = contents / "Frameworks"
    versions = {}
    for consumer in [contents / "MacOS/gimp-next-worker", *sorted(frameworks.glob("libgimp*.dylib"))]:
        dependencies = links(consumer)
        if not dependencies:
            raise SystemExit(f"No relocated dependencies in {consumer}")
        for name, linked in dependencies.items():
            if name == consumer.name:
                continue
            shipped = links(frameworks / name).get(name)
            check_pair(name, linked, shipped, headers)
            versions.setdefault(name, {"runtime": shipped, "linked": {}})["linked"][consumer.name] = linked
    return {"development": headers, "libraries": versions, **load_modules(contents)}
