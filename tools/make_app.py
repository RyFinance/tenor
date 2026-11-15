"""Build "Tenor.app": a native Mac window around this checkout's engine.

    .venv/bin/python tools/make_app.py            # -> dist/Tenor.app
    .venv/bin/python tools/make_app.py --install  # also copies it to ~/Applications

The app runs this project's own environment (.venv) and data folder: move the project and run
this again.
"""
from __future__ import annotations

import argparse
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "Tenor"


def draw_icon(path: Path, size: int = 1024) -> None:
    """The volatility-surface icon from tools/art.py."""
    sys.path.insert(0, str(ROOT / "tools"))
    from art import draw_icon as art_icon
    art_icon(path, size)


def make_icns(png: Path, out: Path) -> bool:
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / "icon.iconset"
        iconset.mkdir()
        for s in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                px = s * scale
                name = f"icon_{s}x{s}{'@2x' if scale == 2 else ''}.png"
                subprocess.run(["sips", "-z", str(px), str(px), str(png), "--out", str(iconset / name)],
                               check=True, capture_output=True)
        return subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(out)], capture_output=True).returncode == 0


def build(dest: Path) -> Path:
    if not (ROOT / ".venv" / "bin" / "python").exists():
        sys.exit("no .venv: create it first (see README)")
    app = dest / f"{NAME}.app"
    if app.exists():
        shutil.rmtree(app)
    macos, res = app / "Contents" / "MacOS", app / "Contents" / "Resources"
    macos.mkdir(parents=True)
    res.mkdir(parents=True)
    r = subprocess.run(["swiftc", "-O", "-o", str(macos / NAME), str(ROOT / "tools" / "TenorApp.swift")],
                       capture_output=True, text=True)
    if r.returncode:
        sys.exit("swiftc failed:\n" + r.stderr)
    png = res / "icon.png"
    draw_icon(png)
    info = {
        "CFBundleName": NAME, "CFBundleDisplayName": NAME, "CFBundleIdentifier": "com.ryfinance.tenor",
        "CFBundleVersion": "0.1.0", "CFBundleShortVersionString": "0.1", "CFBundleExecutable": NAME,
        "CFBundlePackageType": "APPL", "LSMinimumSystemVersion": "13.0", "NSHighResolutionCapable": True,
        "LSApplicationCategoryType": "public.app-category.finance", "TenorRoot": str(ROOT),
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
    }
    if make_icns(png, res / "icon.icns"):
        info["CFBundleIconFile"] = "icon"
    with open(app / "Contents" / "Info.plist", "wb") as f:
        plistlib.dump(info, f)
    return app


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--install", action="store_true")
    a = ap.parse_args()
    app = build(ROOT / "dist")
    print(f"built {app}")
    if a.install:
        target = Path.home() / "Applications" / app.name
        if target.exists():
            shutil.rmtree(target)
        shutil.copytree(app, target, symlinks=True)
        os.utime(target)
        print(f"installed {target}")


if __name__ == "__main__":
    main()
