"""Build SecurityPlus_Mac.zip (for copying the app to a Mac).

Run:  python -I tools/make_mac_zip.py
Layout inside the zip:
  SecurityPlus/<2 md + 2 pdf>
  SecurityPlus/webapp/...      (without personal data: study.sqlite*, backups/, __pycache__/)
Start.command gets Unix permission 755 so it can be double-clicked after unzipping on macOS.
"""
import os
import time
import zipfile

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.dirname(APP)
OUT = os.path.join(SRC_DIR, "SecurityPlus_Mac.zip")
TOP = "SecurityPlus"
DOCS = [
    "Dion_Training_Security_SY0-801_Study_Guide.md",
    "CompTIA_Security_SY0-801_Exam_Objectives_2.0.md",
    "Dion_Training_Security_SY0-801_Study_Guide.pdf",
    "CompTIA_Security_SY0-801_Exam_Objectives_2.0.pdf",
]
SKIP_DIRS = {"__pycache__", "backups"}
SKIP_FILES = {"study.sqlite", "study.sqlite-wal", "study.sqlite-shm"}
EXEC = {"Start.command"}


def add(zf, path, arcname):
    info = zipfile.ZipInfo(arcname, date_time=time.localtime(os.path.getmtime(path))[:6])
    info.create_system = 3  # Unix -> macOS Archive Utility honours the permission bits
    mode = 0o755 if os.path.basename(path) in EXEC else 0o644
    info.external_attr = (0o100000 | mode) << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    with open(path, "rb") as f:
        zf.writestr(info, f.read())


def main():
    n = 0
    with zipfile.ZipFile(OUT, "w") as zf:
        for d in DOCS:
            add(zf, os.path.join(SRC_DIR, d), f"{TOP}/{d}")
            n += 1
        for root, dirs, files in os.walk(APP):
            dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS)
            for fn in sorted(files):
                if fn in SKIP_FILES or fn.endswith(".pyc"):
                    continue
                full = os.path.join(root, fn)
                rel = os.path.relpath(full, APP).replace(os.sep, "/")
                add(zf, full, f"{TOP}/webapp/{rel}")
                n += 1
    print(f"wrote {OUT}  ({n} files, {os.path.getsize(OUT) / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
