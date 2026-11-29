"""Security+ Study Hub - local server (Python standard library only).

Start:  python server.py            (Start.bat does this for you)
Listens on 127.0.0.1 only. Personal data -> data/study.sqlite
"""
import datetime as dt
import json
import os
import re
import shutil
import sqlite3
import sys
import threading
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

APP = os.path.dirname(os.path.abspath(__file__))
SRC_DIR = os.path.dirname(APP)
DATA = os.path.join(APP, "data")
STATIC = os.path.join(APP, "static")
CONTENT = os.path.join(DATA, "content_valid")
TRANSLATIONS = os.path.join(DATA, "translations_valid")
DB_PATH = os.environ.get("STUDYHUB_DB", os.path.join(DATA, "study.sqlite"))
BACKUP_DIR = os.path.join(APP, "backups")
HOST = "127.0.0.1"
PORTS = range(8000, 8011)
PDFS = {
    "dion": "Dion_Training_Security_SY0-801_Study_Guide.pdf",
    "comptia": "CompTIA_Security_SY0-801_Exam_Objectives_2.0.pdf",
}
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml", ".ico": "image/x-icon", ".png": "image/png"}
APP_ID = "securityplus-study-hub"

SCHEMA_VERSION = 1
SCHEMA = """
CREATE TABLE IF NOT EXISTS lesson_progress(lesson_id TEXT PRIMARY KEY, studied INTEGER NOT NULL DEFAULT 0,
    studied_at TEXT, last_opened TEXT);
CREATE TABLE IF NOT EXISTS bookmarks(lesson_id TEXT PRIMARY KEY, created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, lesson_id TEXT, body TEXT NOT NULL,
    created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_notes_lesson ON notes(lesson_id);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS srs(card_id TEXT PRIMARY KEY, ease REAL NOT NULL, interval REAL NOT NULL,
    reps INTEGER NOT NULL, lapses INTEGER NOT NULL, due TEXT NOT NULL, last_review TEXT);
CREATE INDEX IF NOT EXISTS ix_srs_due ON srs(due);
CREATE TABLE IF NOT EXISTS srs_log(id INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL, rating TEXT NOT NULL,
    at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vocab_status(word TEXT PRIMARY KEY, status TEXT, hard INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY AUTOINCREMENT, question_id TEXT NOT NULL,
    lesson_id TEXT, chosen TEXT NOT NULL, correct INTEGER NOT NULL, mode TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_attempts_q ON attempts(question_id);
CREATE TABLE IF NOT EXISTS exams(id INTEGER PRIMARY KEY AUTOINCREMENT, started TEXT, finished TEXT NOT NULL,
    total INTEGER NOT NULL, correct INTEGER NOT NULL, duration_sec INTEGER, detail TEXT);
"""
EXPECTED_TABLES = {"lesson_progress", "bookmarks", "notes", "settings", "srs", "srs_log", "vocab_status", "attempts", "exams"}
SETTING_KEYS = {"theme", "exam_date", "voice", "rate", "last_lesson", "daily_new", "lang"}

_db_lock = threading.Lock()


def read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def now():
    return dt.datetime.now().isoformat(timespec="seconds")


def today():
    return dt.date.today()


def connect(path=None):
    con = sqlite3.connect(path or DB_PATH, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    return con


def init_db(con):
    con.executescript(SCHEMA)
    if con.execute("PRAGMA user_version").fetchone()[0] < SCHEMA_VERSION:
        con.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
    con.commit()


# ---------------- spaced repetition (SM-2 style, 4 buttons) ----------------
def schedule(card, rating):
    ease, interval, reps, lapses = card["ease"], card["interval"], card["reps"], card["lapses"]
    if rating == "again":
        reps, interval, lapses, ease = 0, 0, lapses + 1, max(1.3, ease - 0.2)
    elif rating == "hard":
        interval = max(1, round(interval * 1.2)) if reps else 1
        ease = max(1.3, ease - 0.15)
        reps += 1
    elif rating == "good":
        interval = 1 if reps == 0 else 3 if reps == 1 else max(interval + 1, round(interval * ease))
        reps += 1
    elif rating == "easy":
        interval = 3 if reps == 0 else max(interval + 2, round(interval * ease * 1.3))
        ease += 0.15
        reps += 1
    else:
        raise ValueError("rating")
    due = today() + dt.timedelta(days=int(interval))
    return {"ease": round(ease, 3), "interval": interval, "reps": reps, "lapses": lapses, "due": due.isoformat()}


# ---------------- search index (in-memory, rebuilt at startup) ----------------
class SearchIndex:
    def __init__(self):
        self.con = sqlite3.connect(":memory:", check_same_thread=False)
        self.lock = threading.Lock()
        # FTS5 'trigram' needs SQLite >= 3.34 (older Python builds on macOS may lack it) -> plain table + LIKE fallback
        self.fts = False
        if not os.environ.get("STUDYHUB_NO_FTS"):
            try:
                self.con.execute("CREATE VIRTUAL TABLE idx USING fts5(kind UNINDEXED, ref UNINDEXED, title, body, "
                                 "tokenize='trigram')")
                self.fts = True
            except sqlite3.OperationalError:
                pass
        if not self.fts:
            self.con.execute("CREATE TABLE idx(kind TEXT, ref TEXT, title TEXT, body TEXT)")
        self.build()

    def build(self):
        rows = []
        src = read_json(os.path.join(DATA, "source.json"))
        for ls in src["lessons"]:
            rows.append(("lesson", ls["id"], ls["title"], "\n".join(b["x"] for b in ls["blocks"])))
        for o in src["objectives"]:
            rows.append(("objective", o["id"], f"{o['id']} {o['title']}", "\n".join(i["x"] for i in o["items"])))
        acr_extra = {}
        p = os.path.join(CONTENT, "acronyms.json")
        if os.path.exists(p):
            acr_extra = {a["acr"]: a for a in read_json(p)["acronyms"]}
        for a in src["acronyms"]:
            x = acr_extra.get(a["acr"], {})
            rows.append(("acronym", a["acr"], f"{a['acr']} {a['full']}", f"{x.get('ja', '')} {x.get('vi', '')}"))
        if os.path.isdir(CONTENT):
            for fn in sorted(os.listdir(CONTENT)):
                if not re.fullmatch(r"ch\d\d\.json", fn):
                    continue
                for ls in read_json(os.path.join(CONTENT, fn))["lessons"]:
                    for t in ls.get("terms", []):
                        rows.append(("term", ls["lesson_id"], f"{t['en']} {t['ja']} {t['vi']}",
                                     f"{t['def_en']} {t['def_ja']} {t['def_vi']}"))
                    for v in ls.get("vocab", []):
                        rows.append(("vocab", ls["lesson_id"], f"{v['word']} {v['ja']} {v['vi']}", v["source_quote"]))
                    rows.append(("summary", ls["lesson_id"], "", " ".join(ls.get("summary_vi", []) + ls.get("summary_ja", []))))
        if os.path.isdir(TRANSLATIONS):
            for fn in sorted(os.listdir(TRANSLATIONS)):
                if re.fullmatch(r"ch\d\d\.json", fn):
                    for ls in read_json(os.path.join(TRANSLATIONS, fn))["lessons"]:
                        if ls["blocks"]:
                            rows.append(("translation", ls["lesson_id"], "",
                                         "\n".join(b["ja"] + "\n" + b["vi"] for b in ls["blocks"])))
        with self.lock:
            self.con.executemany("INSERT INTO idx VALUES (?,?,?,?)", rows)
        self.count = len(rows)

    def search(self, q, limit=60):
        q = q.strip()
        if not q:
            return []
        with self.lock:
            if self.fts and len(q) >= 3:
                phrase = '"' + q.replace('"', '""') + '"'
                cur = self.con.execute(
                    "SELECT kind, ref, title, snippet(idx, 3, '[[', ']]', ' … ', 18) FROM idx WHERE idx MATCH ? "
                    "ORDER BY bm25(idx, 0, 0, 10.0, 1.0) LIMIT ?", (phrase, limit))
                return [{"kind": k, "ref": r, "title": t, "snippet": s} for k, r, t, s in cur.fetchall()]
            # short query (trigram needs >= 3 chars) or no FTS5: LIKE scan, title matches first
            like = "%" + q.replace("%", "").replace("_", "") + "%"
            cur = self.con.execute("SELECT kind, ref, title, body FROM idx WHERE title LIKE ? OR body LIKE ? "
                                   "ORDER BY (title LIKE ?) DESC LIMIT ?", (like, like, like, limit))
            return [{"kind": k, "ref": r, "title": t, "snippet": self._snippet(b, q)} for k, r, t, b in cur.fetchall()]

    @staticmethod
    def _snippet(body, q, width=70):
        pos = body.lower().find(q.lower())
        if pos < 0:
            return body[:160]
        a, b = max(0, pos - width), min(len(body), pos + len(q) + width)
        return ("… " if a else "") + body[a:pos] + "[[" + body[pos:pos + len(q)] + "]]" + body[pos + len(q):b] + (" …" if b < len(body) else "")


# ---------------- HTTP ----------------
class Handler(BaseHTTPRequestHandler):
    server_version = "StudyHub/1.0"
    db = None
    index = None
    port = 8000

    def log_message(self, fmt, *args):  # quiet console
        if os.environ.get("STUDYHUB_LOG"):
            super().log_message(fmt, *args)

    # -- helpers --
    def _host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        return host in (f"127.0.0.1:{self.port}", f"localhost:{self.port}")

    def _send(self, code, body=b"", ctype="application/json; charset=utf-8", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
                         "object-src 'self'; frame-ancestors 'self'; connect-src 'self'")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, obj, code=200):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _err(self, code, msg):
        self._json({"error": msg}, code)

    def _file(self, path, ctype=None, download=None):
        with open(path, "rb") as f:
            body = f.read()
        extra = {"Content-Disposition": f'attachment; filename="{download}"'} if download else None
        self._send(200, body, ctype or MIME.get(os.path.splitext(path)[1], "application/octet-stream"), extra)

    # -- GET --
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self._host_ok():
            return self._err(403, "forbidden host")
        u = urlparse(self.path)
        p = u.path
        try:
            if p in ("/", "/index.html"):
                return self._file(os.path.join(STATIC, "index.html"))
            m = re.fullmatch(r"/static/([A-Za-z0-9_\-]+\.(?:js|css|svg|png|ico))", p)
            if m:
                f = os.path.join(STATIC, m.group(1))
                return self._file(f) if os.path.isfile(f) else self._err(404, "not found")
            if p == "/data/source.json":
                return self._file(os.path.join(DATA, "source.json"))
            m = re.fullmatch(r"/data/content/(ch\d\d|acronyms)\.json", p)
            if m:
                f = os.path.join(CONTENT, m.group(1) + ".json")
                return self._file(f) if os.path.isfile(f) else self._json({"lessons": [], "acronyms": []})
            m = re.fullmatch(r"/data/translations/(ch\d\d)\.json", p)
            if m:
                f = os.path.join(TRANSLATIONS, m.group(1) + ".json")
                return self._file(f) if os.path.isfile(f) else self._json({"lessons": []})
            m = re.fullmatch(r"/pdf/(dion|comptia)", p)
            if m:
                return self._file(os.path.join(SRC_DIR, PDFS[m.group(1)]), "application/pdf")
            if p == "/api/ping":
                return self._json({"app": APP_ID})
            if p == "/api/state":
                return self._json(self.state())
            if p == "/api/search":
                q = parse_qs(u.query).get("q", [""])[0][:100]
                return self._json({"results": self.index.search(q)})
            if p == "/api/export/notes.md":
                return self._send(200, self.export_notes().encode("utf-8"), "text/markdown; charset=utf-8",
                                  {"Content-Disposition": 'attachment; filename="notes.md"'})
            if p == "/api/backup":
                os.makedirs(BACKUP_DIR, exist_ok=True)
                f = os.path.join(BACKUP_DIR, f"study-{dt.datetime.now():%Y%m%d-%H%M%S}.sqlite")
                with _db_lock:
                    dst = sqlite3.connect(f)
                    self.db.backup(dst)
                    dst.close()
                return self._file(f, "application/octet-stream", download=os.path.basename(f))
            return self._err(404, "not found")
        except Exception as e:  # never leak a stack trace to the page
            sys.stderr.write(f"GET {p} error: {e!r}\n")
            return self._err(500, "server error")

    # -- POST (JSON only, same origin) --
    def do_POST(self):
        if not self._host_ok():
            return self._err(403, "forbidden host")
        origin = self.headers.get("Origin")
        if origin and origin not in (f"http://127.0.0.1:{self.port}", f"http://localhost:{self.port}"):
            return self._err(403, "forbidden origin")
        p = urlparse(self.path).path
        n = int(self.headers.get("Content-Length") or 0)
        if p == "/api/restore":
            if self.headers.get("Content-Type") != "application/octet-stream" or not 0 < n <= 200_000_000:
                return self._err(400, "bad upload")
            return self.restore(self.rfile.read(n))
        if (self.headers.get("Content-Type") or "").split(";")[0] != "application/json" or n > 2_000_000:
            return self._err(415, "json only")
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(body, dict):
                raise ValueError
        except ValueError:
            return self._err(400, "bad json")
        try:
            with _db_lock:
                res = self.route_post(p, body)
            return self._json(res if res is not None else {"ok": True})
        except KeyError:
            return self._err(404, "not found")
        except (ValueError, TypeError) as e:
            return self._err(400, f"bad request: {e}")
        except Exception as e:
            sys.stderr.write(f"POST {p} error: {e!r}\n")
            return self._err(500, "server error")

    def route_post(self, p, b):
        db = self.db
        lid = b.get("lesson_id")
        if lid is not None and not re.fullmatch(r"L\d{3}", str(lid)):
            raise ValueError("lesson_id")
        if p == "/api/lesson":
            if b.get("opened"):
                db.execute("INSERT INTO lesson_progress(lesson_id, last_opened) VALUES(?,?) "
                           "ON CONFLICT(lesson_id) DO UPDATE SET last_opened=excluded.last_opened", (lid, now()))
                db.execute("INSERT OR REPLACE INTO settings VALUES('last_lesson', ?)", (lid,))
            if "studied" in b:
                st = 1 if b["studied"] else 0
                db.execute("INSERT INTO lesson_progress(lesson_id, studied, studied_at) VALUES(?,?,?) "
                           "ON CONFLICT(lesson_id) DO UPDATE SET studied=excluded.studied, studied_at=excluded.studied_at",
                           (lid, st, now() if st else None))
        elif p == "/api/bookmark":
            if b.get("on"):
                db.execute("INSERT OR IGNORE INTO bookmarks VALUES(?,?)", (lid, now()))
            else:
                db.execute("DELETE FROM bookmarks WHERE lesson_id=?", (lid,))
        elif p == "/api/note":
            text = str(b.get("body", ""))[:20000]
            if b.get("id"):
                if text.strip():
                    db.execute("UPDATE notes SET body=?, updated=? WHERE id=?", (text, now(), int(b["id"])))
                else:
                    db.execute("DELETE FROM notes WHERE id=?", (int(b["id"]),))
            elif text.strip():
                db.execute("INSERT INTO notes(lesson_id, body, created, updated) VALUES(?,?,?,?)", (lid, text, now(), now()))
        elif p == "/api/settings":
            k = b.get("key")
            if k not in SETTING_KEYS:
                raise ValueError("key")
            db.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", (k, str(b.get("value", ""))[:200]))
        elif p == "/api/srs":
            cid, rating = str(b.get("card_id", "")), b.get("rating")
            if not re.fullmatch(r"[A-Za-z0-9:_\-./ ]{1,120}", cid):
                raise ValueError("card_id")
            row = db.execute("SELECT * FROM srs WHERE card_id=?", (cid,)).fetchone()
            card = dict(row) if row else {"ease": 2.5, "interval": 0, "reps": 0, "lapses": 0}
            nc = schedule(card, rating)
            db.execute("INSERT OR REPLACE INTO srs VALUES(?,?,?,?,?,?,?)",
                       (cid, nc["ease"], nc["interval"], nc["reps"], nc["lapses"], nc["due"], now()))
            db.execute("INSERT INTO srs_log(card_id, rating, at) VALUES(?,?,?)", (cid, rating, now()))
            db.commit()
            return {"card": dict(card_id=cid, **nc)}
        elif p == "/api/vocab":
            w = str(b.get("word", ""))[:100]
            if not w:
                raise ValueError("word")
            db.execute("INSERT INTO vocab_status(word, status, hard) VALUES(?,?,?) ON CONFLICT(word) DO UPDATE SET "
                       "status=excluded.status, hard=excluded.hard", (w, str(b.get("status", ""))[:20], 1 if b.get("hard") else 0))
        elif p == "/api/attempts":
            items = b.get("items")
            if not isinstance(items, list) or len(items) > 200:
                raise ValueError("items")
            mode = str(b.get("mode", "practice"))[:20]
            for it in items:
                qid = str(it.get("question_id", ""))
                if not re.fullmatch(r"L\d{3}-Q\d{1,2}", qid):
                    raise ValueError("question_id")
                chosen = [int(x) for x in it.get("chosen", [])][:6]
                db.execute("INSERT INTO attempts(question_id, lesson_id, chosen, correct, mode, at) VALUES(?,?,?,?,?,?)",
                           (qid, qid[:4], json.dumps(chosen), 1 if it.get("correct") else 0, mode, now()))
            if b.get("exam"):
                e = b["exam"]
                db.execute("INSERT INTO exams(started, finished, total, correct, duration_sec, detail) VALUES(?,?,?,?,?,?)",
                           (str(e.get("started", ""))[:30], now(), int(e["total"]), int(e["correct"]),
                            int(e.get("duration_sec", 0)), json.dumps(e.get("by_domain", {}))[:5000]))
        else:
            raise KeyError(p)
        db.commit()
        return None

    # -- aggregates --
    def state(self):
        db = self.db
        with _db_lock:
            q = lambda sql, *a: [dict(r) for r in db.execute(sql, a).fetchall()]
            return {
                "progress": q("SELECT * FROM lesson_progress"),
                "bookmarks": [r["lesson_id"] for r in q("SELECT lesson_id FROM bookmarks ORDER BY created DESC")],
                "notes": q("SELECT * FROM notes ORDER BY updated DESC"),
                "settings": {r["key"]: r["value"] for r in q("SELECT * FROM settings")},
                "srs": q("SELECT card_id, ease, interval, reps, lapses, due FROM srs"),
                "srs_today": db.execute("SELECT COUNT(*) FROM srs_log WHERE substr(at,1,10)=?", (today().isoformat(),)).fetchone()[0],
                "vocab": q("SELECT * FROM vocab_status"),
                "question_stats": q("SELECT question_id, COUNT(*) n, SUM(correct) ok, "
                                    "(SELECT correct FROM attempts a2 WHERE a2.question_id=a.question_id ORDER BY id DESC LIMIT 1) last "
                                    "FROM attempts a GROUP BY question_id"),
                "exams": q("SELECT id, finished, total, correct, duration_sec, detail FROM exams ORDER BY id DESC LIMIT 20"),
                "today": today().isoformat(),
            }

    def export_notes(self):
        src = read_json(os.path.join(DATA, "source.json"))
        titles = {l["id"]: (l["title"], l["page"]) for l in src["lessons"]}
        out = ["# Ghi chú học Security+", ""]
        with _db_lock:
            rows = self.db.execute("SELECT * FROM notes ORDER BY lesson_id, created").fetchall()
        for r in rows:
            t = titles.get(r["lesson_id"])
            out.append(f"## {r['lesson_id'] or '-'} {t[0] if t else ''}" + (f" (PDF p.{t[1]})" if t else ""))
            out.append(f"_{r['updated']}_")
            out.append("")
            out.append(r["body"])
            out.append("")
        return "\n".join(out)

    def restore(self, raw):
        if not raw.startswith(b"SQLite format 3\x00"):
            return self._err(400, "not a sqlite file")
        os.makedirs(BACKUP_DIR, exist_ok=True)
        tmp = os.path.join(BACKUP_DIR, "_restore_upload.sqlite")
        with open(tmp, "wb") as f:
            f.write(raw)
        try:
            c = sqlite3.connect(tmp)
            tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            ok = c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            c.close()
        except sqlite3.DatabaseError:
            tables, ok = set(), False
        if not ok or not EXPECTED_TABLES <= tables:
            os.remove(tmp)
            return self._err(400, "file is not a Study Hub backup")
        with _db_lock:
            safety = os.path.join(BACKUP_DIR, f"before-restore-{dt.datetime.now():%Y%m%d-%H%M%S}.sqlite")
            d = sqlite3.connect(safety); self.db.backup(d); d.close()
            s = sqlite3.connect(tmp); s.backup(self.db); s.close()
            init_db(self.db)
        os.remove(tmp)
        return self._json({"ok": True, "safety_backup": os.path.basename(safety)})


def find_running():
    import urllib.request
    for port in PORTS:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=0.4) as r:
                if json.loads(r.read()).get("app") == APP_ID:
                    return port
        except Exception:
            pass
    return None


def make_server(port=None, db_path=None):
    os.makedirs(DATA, exist_ok=True)
    db = connect(db_path)
    init_db(db)
    Handler.db = db
    Handler.index = SearchIndex()
    for p in ([port] if port else PORTS):
        try:
            srv = ThreadingHTTPServer((HOST, p), Handler)
            Handler.port = p
            return srv
        except OSError:
            continue
    raise SystemExit("Không tìm được cổng trống (8000-8010). Hãy đóng bớt ứng dụng rồi thử lại.")


def main():
    no_browser = "--no-browser" in sys.argv
    running = find_running()
    if running:
        print(f"App đang chạy sẵn tại http://127.0.0.1:{running}  → mở trình duyệt.")
        if not no_browser:
            webbrowser.open(f"http://127.0.0.1:{running}/")
        return
    t0 = dt.datetime.now()
    srv = make_server()
    url = f"http://127.0.0.1:{Handler.port}/"
    ms = (dt.datetime.now() - t0).total_seconds() * 1000
    print("=" * 60)
    print(f" Security+ Study Hub đang chạy: {url}")
    print(f" (khởi động {ms:.0f} ms, chỉ máy này truy cập được)")
    print(" Muốn TẮT app: đóng cửa sổ này (hoặc bấm Ctrl+C).")
    print("=" * 60)
    if not no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        Handler.db.close()


if __name__ == "__main__":
    main()
