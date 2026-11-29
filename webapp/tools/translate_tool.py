"""Full-text translation (JA + VI) of every lesson line, with automatic checks.

  python -I tools/translate_tool.py prepare          -> data/translate_input/chNN.txt (numbered lines to translate)
  python -I tools/translate_tool.py validate [chNN]  -> data/translations_valid/chNN.json + coverage report

Input written by translators: data/translations/chNN.json
  {"chapter": "ch02", "lessons": [{"lesson_id": "L006", "blocks": [{"i": 0, "ja": "...", "vi": "..."}, ...]}]}
  `i` = index of the line inside source.json lesson.blocks (heading lines are not translated).

Checks per line (a line failing any check is NOT published; the app then shows "not translated yet"):
  * ja and vi present and non-empty, no line missing / duplicated / unknown;
  * every digit group in the English line appears in both translations (numbers must not change or vanish);
  * every ALL-CAPS token / acronym (e.g. CIA, SHA, NIST, AWS) appears verbatim in both translations;
  * Japanese line actually contains Japanese characters; length ratio is sane (no truncated/padded lines).
"""
import json
import os
import re
import sys

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(APP, "data", "source.json")
IN_TXT = os.path.join(APP, "data", "translate_input")
IN_DIR = os.path.join(APP, "data", "translations")
OUT_DIR = os.path.join(APP, "data", "translations_valid")
REPORT = os.path.join(APP, "data", "translation_report.txt")

JA_CHARS = re.compile(r"[぀-ヿ㐀-鿿]")
ACRO = re.compile(r"(?<![A-Za-z0-9])[A-Z][A-Z0-9]{1,}(?:-[A-Z0-9]+)*(?![a-z])")


def load_src():
    with open(SRC, encoding="utf-8") as f:
        return json.load(f)


def lines_of(lesson):
    return [(i, b["x"]) for i, b in enumerate(lesson["blocks"]) if b["t"] != "h"]


SCALED = re.compile(r"\d+(?:[.,]\d+)*\s*(?:thousand|million|billion|trillion)\b", re.I)


def digits(s):
    return set(re.findall(r"\d+", s))


def fixed_digits(en):
    """Digit groups that must appear unchanged. Amounts with thousand/million/billion are exempt,
    because they are naturally converted (2.9 billion -> 29億 / 2,9 tỷ)."""
    return digits(SCALED.sub(" ", en))


# caps tokens that are ordinary words or are normally translated (US -> 米国 / Mỹ, VP -> 副社長 ...)
TRANSLATABLE = {"OR", "NOT", "ONLY", "AT", "ONE", "SO", "AM", "PM", "US", "UK", "EU", "VP", "PR", "HR", "CEO", "CFO"}


# ordinary English words written in capitals for emphasis in the source (checked in context) -> may be translated
EMPHASIS = {"MUST", "BEST", "BUSINESS", "TECHNOLOGY", "PERSON", "SYSTEM", "CONTROLLER", "PROCESSOR"}


def acronyms(s):
    return set(ACRO.findall(s)) - TRANSLATABLE - EMPHASIS


def check_line(en, ja, vi):
    errs = []
    if not (isinstance(ja, str) and ja.strip()):
        errs.append("ja missing")
    if not (isinstance(vi, str) and vi.strip()):
        errs.append("vi missing")
    if errs:
        return errs
    for lang, tr in (("ja", ja), ("vi", vi)):
        miss = sorted(d for d in fixed_digits(en) if d not in digits(tr))
        if miss:
            errs.append(f"{lang} lost numbers {miss}")
        miss = sorted(a for a in acronyms(en) if a not in tr)
        if miss:
            errs.append(f"{lang} lost terms {miss}")
    if not JA_CHARS.search(ja):
        errs.append("ja has no Japanese text")
    r_vi = len(vi) / max(1, len(en))
    if r_vi < 0.4 or r_vi > 2.5:
        errs.append(f"vi length ratio {r_vi:.2f} suspicious")
    r_ja = len(ja) / max(1, len(en))
    if r_ja < 0.15 or r_ja > 1.6:
        errs.append(f"ja length ratio {r_ja:.2f} suspicious")
    return errs


def prepare():
    src = load_src()
    lessons = {l["id"]: l for l in src["lessons"]}
    os.makedirs(IN_TXT, exist_ok=True)
    for ch in src["chapters"]:
        with open(os.path.join(IN_TXT, ch["id"] + ".txt"), "w", encoding="utf-8") as f:
            f.write(f"CHAPTER {ch['id']}: {ch['title']}\n")
            f.write("Format of each line:  [LESSON_ID#i] English text   -> translate each into ja + vi with the same i\n\n")
            for lid in ch["lessons"]:
                l = lessons[lid]
                f.write(f"=== {lid} | {l['title']} ===\n")
                for i, b in enumerate(l["blocks"]):
                    if b["t"] == "h":
                        f.write(f"   ({b['x']})\n")
                    else:
                        f.write(f"[{lid}#{i}] {'  ' * b.get('lv', 0)}{b['x']}\n")
                f.write("\n")
    print("wrote", IN_TXT)


def validate(targets):
    src = load_src()
    lessons = {l["id"]: l for l in src["lessons"]}
    chapters = {c["id"]: c for c in src["chapters"]}
    targets = targets or sorted(chapters)
    os.makedirs(OUT_DIR, exist_ok=True)
    report, total_lines, ok_lines = [], 0, 0
    for cid in sorted(chapters):
        n_lines = sum(len(lines_of(lessons[lid])) for lid in chapters[cid]["lessons"])
        path = os.path.join(IN_DIR, cid + ".json")
        if cid not in targets:
            continue
        total_lines += n_lines
        if not os.path.exists(path):
            report.append(f"[{cid}] not translated yet (0/{n_lines})")
            continue
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except ValueError as e:
            report.append(f"[{cid}] INVALID JSON: {e}")
            continue
        errs, out = [], []
        seen_lessons = set()
        for item in data.get("lessons") or []:
            lid = item.get("lesson_id")
            if lid not in chapters[cid]["lessons"]:
                errs.append(f"{lid}: lesson not in {cid}")
                continue
            seen_lessons.add(lid)
            src_lines = dict(lines_of(lessons[lid]))
            got = {}
            for b in item.get("blocks") or []:
                i = b.get("i")
                if i not in src_lines:
                    errs.append(f"{lid}#{i}: no such line")
                    continue
                if i in got:
                    errs.append(f"{lid}#{i}: duplicated")
                    continue
                got[i] = b
            good = []
            for i, en in src_lines.items():
                b = got.get(i)
                if not b:
                    errs.append(f"{lid}#{i}: missing")
                    continue
                e = check_line(en, b.get("ja"), b.get("vi"))
                if e:
                    errs.append(f"{lid}#{i}: " + "; ".join(e))
                    continue
                good.append({"i": i, "ja": b["ja"].strip(), "vi": b["vi"].strip()})
            ok_lines += len(good)
            out.append({"lesson_id": lid, "blocks": good})
        for lid in chapters[cid]["lessons"]:
            if lid not in seen_lessons and lines_of(lessons[lid]):
                errs.append(f"{lid}: lesson missing")
        with open(os.path.join(OUT_DIR, cid + ".json"), "w", encoding="utf-8") as f:
            json.dump({"chapter": cid, "lessons": out}, f, ensure_ascii=False)
        good_n = sum(len(x["blocks"]) for x in out)
        report.append(f"[{cid}] lines ok={good_n}/{n_lines} issues={len(errs)}")
        report.extend("    " + e for e in errs)
    head = f"TRANSLATION COVERAGE: {ok_lines}/{total_lines} lines = {ok_lines / max(1, total_lines) * 100:.1f}%"
    report.insert(0, head)
    if len(targets) < len(chapters):
        print("\n".join(report))
        return
    with open(REPORT, "w", encoding="utf-8") as f:
        f.write("\n".join(report) + "\n")
    print("\n".join(l for l in report if not l.startswith("    ")))
    print("details:", REPORT)


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in ("prepare", "validate"):
        sys.exit(__doc__)
    prepare() if sys.argv[1] == "prepare" else validate(sys.argv[2:])
