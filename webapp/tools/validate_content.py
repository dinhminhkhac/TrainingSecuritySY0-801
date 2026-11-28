"""Validate AI-generated learning content against the SSOT (data/source.json).

Rules (anti-hallucination):
  * every term / vocab / question must carry `source_quote`, an exact (whitespace-normalised)
    substring of ONE bullet/paragraph of the same lesson;
  * term `en` and vocab `word` must literally appear in that lesson's text;
  * question structure must be valid (choices, answer indexes, notes per choice).
Invalid items are dropped (never "fixed" silently) and listed in the report.
Writes data/content_valid/<chapter>.json (only valid items) + prints coverage.

Run:  python -I tools/validate_content.py            (all chapters)
      python -I tools/validate_content.py ch02 ch03  (some chapters)
"""
import json
import os
import re
import sys

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(APP, "data", "source.json")
IN_DIR = os.path.join(APP, "data", "content")
OUT_DIR = os.path.join(APP, "data", "content_valid")
REPORT = os.path.join(APP, "data", "content_report.txt")

QUOTE_TR = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-"})


def norm(s):
    return re.sub(r"\s+", " ", (s or "").translate(QUOTE_TR)).strip().lower()


def nonempty(*vals):
    return all(isinstance(v, str) and v.strip() for v in vals)


def check_lesson(item, lesson, errs):
    lid = lesson["id"]
    segs = [norm(b["x"]) for b in lesson["blocks"] if b["t"] != "h"]
    full = " ".join(segs)

    def quote_ok(q):
        nq = norm(q)
        return len(nq) >= 12 and any(nq in s for s in segs)

    out = {"lesson_id": lid}
    for k in ("summary_vi", "summary_ja"):
        v = item.get(k)
        if isinstance(v, list) and 1 <= len(v) <= 8 and all(nonempty(x) for x in v):
            out[k] = v
        else:
            errs.append(f"{lid} {k}: missing/invalid")

    out["terms"] = []
    for n, t in enumerate(item.get("terms") or [], 1):
        tag = f"{lid} term#{n} {t.get('en')!r}"
        if not nonempty(t.get("en"), t.get("ja"), t.get("vi"), t.get("def_en"), t.get("def_ja"), t.get("def_vi")):
            errs.append(tag + ": missing field"); continue
        if not quote_ok(t.get("source_quote")):
            errs.append(tag + ": source_quote not found in lesson"); continue
        if norm(t["en"]) not in full:
            errs.append(tag + ": term not in lesson text"); continue
        out["terms"].append({k: t[k] for k in ("en", "ja", "vi", "def_en", "def_ja", "def_vi", "source_quote")})

    out["vocab"] = []
    for n, v in enumerate(item.get("vocab") or [], 1):
        tag = f"{lid} vocab#{n} {v.get('word')!r}"
        if not nonempty(v.get("word"), v.get("ipa"), v.get("pos"), v.get("vi"), v.get("ja")):
            errs.append(tag + ": missing field"); continue
        if not quote_ok(v.get("source_quote")):
            errs.append(tag + ": source_quote not found in lesson"); continue
        if norm(v["word"]) not in norm(v["source_quote"]):
            errs.append(tag + ": word not in its source_quote"); continue
        out["vocab"].append({k: v[k] for k in ("word", "ipa", "pos", "vi", "ja", "source_quote")})

    out["questions"] = []
    for n, q in enumerate(item.get("questions") or [], 1):
        tag = f"{lid} q#{n}"
        ch, ans, notes = q.get("choices"), q.get("answer"), q.get("choice_notes_vi")
        typ = q.get("type")
        if typ not in ("single", "multi") or not nonempty(q.get("stem"), q.get("explain_vi")):
            errs.append(tag + ": bad type/stem/explain"); continue
        if not (isinstance(ch, list) and 4 <= len(ch) <= 6 and all(nonempty(c) for c in ch)
                and len({norm(c) for c in ch}) == len(ch)):
            errs.append(tag + ": bad choices"); continue
        if not (isinstance(ans, list) and ans and all(isinstance(a, int) and 0 <= a < len(ch) for a in ans)
                and len(set(ans)) == len(ans)):
            errs.append(tag + ": bad answer"); continue
        if (typ == "single") != (len(ans) == 1):
            errs.append(tag + ": answer count does not match type"); continue
        if not (isinstance(notes, list) and len(notes) == len(ch) and all(nonempty(x) for x in notes)):
            errs.append(tag + ": choice_notes_vi must have one note per choice"); continue
        if not quote_ok(q.get("source_quote")):
            errs.append(tag + ": source_quote not found in lesson"); continue
        out["questions"].append({"id": f"{lid}-Q{len(out['questions']) + 1}", "type": typ, "stem": q["stem"],
                                 "choices": ch, "answer": sorted(ans), "explain_vi": q["explain_vi"],
                                 "choice_notes_vi": notes, "source_quote": q["source_quote"],
                                 "lesson_id": lid})
    return out


def main(argv):
    src = json.load(open(SRC, encoding="utf-8"))
    lessons = {l["id"]: l for l in src["lessons"]}
    chapters = {c["id"]: c for c in src["chapters"]}
    targets = argv or sorted(chapters)
    os.makedirs(OUT_DIR, exist_ok=True)
    report = []
    totals = {"terms": 0, "vocab": 0, "questions": 0, "dropped": 0}
    for cid in targets:
        path = os.path.join(IN_DIR, cid + ".json")
        if not os.path.exists(path):
            continue
        errs = []
        try:
            data = json.load(open(path, encoding="utf-8"))
        except ValueError as e:
            report.append(f"[{cid}] INVALID JSON: {e}")
            continue
        if data.get("chapter") != cid:
            errs.append(f"chapter field {data.get('chapter')!r} != {cid}")
        valid = []
        for item in data.get("lessons") or []:
            lid = item.get("lesson_id")
            if lid not in chapters[cid]["lessons"]:
                errs.append(f"{lid}: lesson not in chapter {cid}"); continue
            valid.append(check_lesson(item, lessons[lid], errs))
        for v in valid:
            for k in ("terms", "vocab", "questions"):
                totals[k] += len(v[k])
        totals["dropped"] += sum(1 for e in errs if "#" in e)
        json.dump({"schema_version": 1, "chapter": cid, "lessons": valid},
                  open(os.path.join(OUT_DIR, cid + ".json"), "w", encoding="utf-8"), ensure_ascii=False)
        report.append(f"[{cid}] lessons={len(valid)} issues={len(errs)}")
        report.extend("    " + e for e in errs)

    # acronyms
    acr_path = os.path.join(IN_DIR, "acronyms.json")
    if os.path.exists(acr_path):
        known = {a["acr"] for a in src["acronyms"]}
        good, bad = [], []
        for a in json.load(open(acr_path, encoding="utf-8")).get("acronyms", []):
            if a.get("acr") in known and nonempty(a.get("ja"), a.get("vi")):
                good.append({"acr": a["acr"], "ja": a["ja"], "vi": a["vi"]})
            else:
                bad.append(a.get("acr"))
        json.dump({"acronyms": good}, open(os.path.join(OUT_DIR, "acronyms.json"), "w", encoding="utf-8"), ensure_ascii=False)
        report.append(f"[acronyms] valid={len(good)}/{len(known)} rejected={bad}")

    # coverage over ALL content lessons (Section Review = reflection prompts only, excluded)
    content_lessons = [l for l in src["lessons"] if l["title"] != "Section Review"]
    covered = 0
    for cid in chapters:
        p = os.path.join(OUT_DIR, cid + ".json")
        if not os.path.exists(p):
            continue
        for v in json.load(open(p, encoding="utf-8"))["lessons"]:
            if v.get("summary_vi") and v.get("summary_ja") and v["terms"] and v["questions"]:
                covered += 1
    cov = f"COVERAGE: {covered}/{len(content_lessons)} content lessons = {covered / len(content_lessons) * 100:.1f}%"
    summary = f"{cov} | valid terms={totals['terms']} vocab={totals['vocab']} questions={totals['questions']} dropped={totals['dropped']}"
    report.insert(0, summary)
    if argv:  # partial run (e.g. by a content agent): print full details, don't touch the shared report
        print("\n".join(report))
        return
    open(REPORT, "w", encoding="utf-8").write("\n".join(report) + "\n")
    print("\n".join(l for l in report if not l.startswith("    "))[:4000])
    print("details:", REPORT)


if __name__ == "__main__":
    main(sys.argv[1:])
