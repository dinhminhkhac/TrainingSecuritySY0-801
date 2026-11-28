"""Parse the two reviewed Markdown files (SSOT) into data/source.json.

Only deterministic parsing - no AI, no rewriting of the original text.
Run:  python -I tools/build_source.py
"""
import difflib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
SRC_DIR = os.path.dirname(APP)  # "Z pdf" folder (md + pdf live here)
DION_MD = os.path.join(SRC_DIR, "Dion_Training_Security_SY0-801_Study_Guide.md")
COMP_MD = os.path.join(SRC_DIR, "CompTIA_Security_SY0-801_Exam_Objectives_2.0.md")
OUT = os.path.join(APP, "data", "source.json")
CH_TXT_DIR = os.path.join(APP, "data", "chapters_text")

DION_PDF = "Dion_Training_Security_SY0-801_Study_Guide.pdf"
COMP_PDF = "CompTIA_Security_SY0-801_Exam_Objectives_2.0.pdf"


def parse_dion(path):
    lines = open(path, encoding="utf-8").read().split("\n")
    # ---- TOC ----
    toc = []
    i_toc = lines.index("## Table of Contents")
    i = i_toc + 1
    while i < len(lines):
        m = re.match(r"^(\s*)- (.*) — p\.(\d+)$", lines[i])
        if m:
            toc.append((m.group(2), int(m.group(3))))
        elif lines[i].startswith("#"):
            break
        i += 1
    body_start = i

    chapters = []
    cur_ch = None
    cur_ls = None
    cur_block = None  # name of ### block
    for ln in lines[body_start:]:
        if ln.startswith("# "):
            cur_ch = {"title": ln[2:].strip(), "meta": "", "lessons": []}
            chapters.append(cur_ch)
            cur_ls = None
            continue
        if cur_ch is None:
            continue
        if ln.startswith("*") and ln.endswith("*") and cur_ls is None and not cur_ch["meta"]:
            cur_ch["meta"] = ln.strip("*")
            continue
        if ln.startswith("## "):
            cur_ls = {"title": ln[3:].strip(), "blocks": []}
            cur_ch["lessons"].append(cur_ls)
            cur_block = None
            continue
        if cur_ls is None:
            if ln.strip():
                raise ValueError("text outside lesson: " + ln[:80])
            continue
        if ln.startswith("### "):
            cur_ls["blocks"].append({"t": "h", "x": ln[4:].strip()})
            continue
        m = re.match(r"^( *)- (.*)$", ln)
        if m:
            cur_ls["blocks"].append({"t": "li", "lv": len(m.group(1)) // 2, "x": m.group(2)})
            continue
        if ln.strip():
            cur_ls["blocks"].append({"t": "p", "x": ln.strip()})

    # ---- align with TOC to get pages ----
    flat = []
    for ch in chapters:
        flat.append(("ch", ch))
        for ls in ch["lessons"]:
            flat.append(("ls", ls))
    if len(flat) != len(toc):
        raise ValueError(f"TOC entries {len(toc)} != body headings {len(flat)}")
    for (kind, obj), (title, page) in zip(flat, toc):
        if obj["title"] != title:
            # the original PDF TOC has a typo ("Plaform Diversity"); accept near-identical titles only
            if difflib.SequenceMatcher(None, obj["title"], title).ratio() < 0.9:
                raise ValueError(f"TOC mismatch: {obj['title']!r} vs {title!r}")
            obj["toc_title"] = title
        obj["page"] = page
    return chapters


def parse_comptia(path):
    lines = open(path, encoding="utf-8").read().split("\n")
    domains, objectives, acronyms, weights, hw = [], [], [], [], []
    cur_obj = None
    section = None
    for ln in lines:
        m = re.match(r"^## (\d)\.0\s+(.*)$", ln)
        if m:
            domains.append({"id": m.group(1), "title": m.group(2).strip()})
            section = "obj"; cur_obj = None
            continue
        if ln.startswith("## "):
            section = ln[3:].strip()
            cur_obj = None
            continue
        m = re.match(r"^### (\d\.\d+) (.*)$", ln)
        if m and section == "obj":
            cur_obj = {"id": m.group(1), "domain": m.group(1).split(".")[0], "title": m.group(2).strip(), "items": []}
            objectives.append(cur_obj)
            continue
        m = re.match(r"^( *)- (.*)$", ln)
        if m and section == "obj" and cur_obj:
            cur_obj["items"].append({"lv": len(m.group(1)) // 2, "x": m.group(2).replace("**", "")})
            continue
        m = re.match(r"^\| (.+?) \| (.+?) \|$", ln)
        if m and not ln.startswith("|---"):
            a, b = m.group(1), m.group(2)
            if section == "CompTIA Security+ Acronym List" and a != "ACRONYM":
                acronyms.append({"acr": a, "full": b})
            elif section == "EXAM OBJECTIVES (DOMAINS)" and a != "DOMAIN":
                weights.append({"domain": a, "pct": b})
    return domains, objectives, acronyms, weights


def lesson_text(ls):
    return "\n".join(b["x"] for b in ls["blocks"])


def main():
    chapters = parse_dion(DION_MD)
    domains, objectives, acronyms, weights = parse_comptia(COMP_MD)

    lessons = []
    n = 0
    out_ch = []
    for ci, ch in enumerate(chapters, 1):
        cid = f"ch{ci:02d}"
        ids = []
        for ls in ch["lessons"]:
            n += 1
            lid = f"L{n:03d}"
            objs = re.findall(r"\(OBJ\. ([\d.]+)\)", ls["title"])
            lessons.append({"id": lid, "chapter": cid, "title": ls["title"], "page": ls["page"],
                            "objectives": objs, "blocks": ls["blocks"]})
            ids.append(lid)
        m = re.search(r"Exam Objectives: (.*)$", ch["meta"])
        out_ch.append({"id": cid, "title": ch["title"], "page": ch["page"], "meta": ch["meta"],
                       "objectives": [x.strip() for x in m.group(1).split(",")] if m else [],
                       "lessons": ids})
    # page ranges
    for k, ls in enumerate(lessons):
        nxt = lessons[k + 1]["page"] if k + 1 < len(lessons) else 336
        ls["page_end"] = max(ls["page"], nxt if nxt == ls["page"] else nxt)

    data = {
        "generated_by": "tools/build_source.py (deterministic parse of reviewed Markdown)",
        "documents": {
            "dion": {"title": "Dion Training Security+ (SY0-801) Study Guide", "version": "1.0", "pdf": DION_PDF, "pages": 336},
            "comptia": {"title": "CompTIA Security+ SY0-801 V8 Exam Objectives", "version": "2.0", "pdf": COMP_PDF, "pages": 27},
        },
        "domain_weights": {
            "source": "CompTIA Exam Objectives v2.0, page 3",
            "values": weights,
            "note": "Dion Study Guide (page 335) lists different weights: 12% / 22% / 18% / 28% / 20%. The app uses the official CompTIA values.",
        },
        "domains": domains,
        "objectives": objectives,
        "acronyms": acronyms,
        "chapters": out_ch,
        "lessons": lessons,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))

    # per-chapter plain text (input for content generation + quote validation)
    os.makedirs(CH_TXT_DIR, exist_ok=True)
    for ch in out_ch:
        with open(os.path.join(CH_TXT_DIR, ch["id"] + ".txt"), "w", encoding="utf-8") as f:
            f.write(f"CHAPTER {ch['id']}: {ch['title']}\n\n")
            for lid in ch["lessons"]:
                ls = next(l for l in lessons if l["id"] == lid)
                f.write(f"=== LESSON {lid} | {ls['title']} | PDF page {ls['page']} ===\n")
                for b in ls["blocks"]:
                    if b["t"] == "h":
                        f.write(f"[{b['x']}]\n")
                    elif b["t"] == "li":
                        f.write("  " * b["lv"] + "- " + b["x"] + "\n")
                    else:
                        f.write(b["x"] + "\n")
                f.write("\n")

    print(f"chapters={len(out_ch)} lessons={len(lessons)} domains={len(domains)} "
          f"objectives={len(objectives)} acronyms={len(acronyms)} weights={len(weights)}")
    print("wrote", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    sys.exit(main())
