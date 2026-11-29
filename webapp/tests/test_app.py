"""Run from the webapp folder:  python -I -m unittest discover -s tests -v"""
import http.client
import json
import os
import sys
import tempfile
import threading
import unittest

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, APP)
sys.path.insert(0, os.path.join(APP, "tools"))
import server  # noqa: E402
import validate_content  # noqa: E402

PORT = 8765
SRC = json.load(open(os.path.join(APP, "data", "source.json"), encoding="utf-8"))


class SourceDataTest(unittest.TestCase):
    def test_counts(self):
        self.assertEqual(len(SRC["chapters"]), 31)
        self.assertEqual(len(SRC["lessons"]), 336)
        self.assertEqual(len(SRC["domains"]), 5)
        self.assertEqual(len(SRC["objectives"]), 27)
        self.assertEqual(len(SRC["acronyms"]), 106)

    def test_pages_monotonic_and_in_range(self):
        pages = [l["page"] for l in SRC["lessons"]]
        self.assertEqual(pages, sorted(pages))
        self.assertTrue(all(16 <= p <= 336 for p in pages))

    def test_objective_tags_exist(self):
        ids = {o["id"] for o in SRC["objectives"]}
        for l in SRC["lessons"]:
            for o in l["objectives"]:
                self.assertIn(o, ids, l["title"])

    def test_domain_weights_official(self):
        self.assertEqual([v["pct"] for v in SRC["domain_weights"]["values"]][:5], ["16%", "24%", "19%", "27%", "14%"])

    def test_platform_diversity_is_a_lesson(self):  # regression: PDF TOC typo "Plaform"
        self.assertTrue(any(l["title"] == "Platform Diversity (OBJ. 3.4)" for l in SRC["lessons"]))


class ValidatorTest(unittest.TestCase):
    def setUp(self):
        self.lesson = next(l for l in SRC["lessons"] if l["id"] == "L009")
        self.quote = next(b["x"] for b in self.lesson["blocks"] if b["t"] == "li")

    def item(self, **over):
        base = {"lesson_id": "L009", "summary_vi": ["a"], "summary_ja": ["b"],
                "terms": [{"en": "Integrity", "ja": "完全性", "vi": "toàn vẹn", "def_en": "x", "def_ja": "x", "def_vi": "x",
                           "source_quote": self.quote}],
                "vocab": [], "questions": []}
        base.update(over)
        return base

    def test_valid_term_kept(self):
        errs = []
        out = validate_content.check_lesson(self.item(), self.lesson, errs)
        self.assertEqual(len(out["terms"]), 1, errs)

    def test_invented_quote_dropped(self):
        it = self.item()
        it["terms"][0]["source_quote"] = "Integrity is guaranteed by quantum blockchain firewalls."
        errs = []
        out = validate_content.check_lesson(it, self.lesson, errs)
        self.assertEqual(out["terms"], [])
        self.assertTrue(any("source_quote" in e for e in errs))

    def test_term_not_in_lesson_dropped(self):
        it = self.item()
        it["terms"][0]["en"] = "Zero Trust"
        errs = []
        self.assertEqual(validate_content.check_lesson(it, self.lesson, errs)["terms"], [])

    def test_bad_question_dropped(self):
        q = {"type": "single", "stem": "s", "choices": ["a", "b", "c", "d"], "answer": [0, 1], "explain_vi": "e",
             "choice_notes_vi": ["1", "2", "3", "4"], "source_quote": self.quote}
        errs = []
        self.assertEqual(validate_content.check_lesson(self.item(questions=[q]), self.lesson, errs)["questions"], [])


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        cls.db = os.path.join(cls.tmp, "t.sqlite")
        server.BACKUP_DIR = os.path.join(cls.tmp, "backups")
        cls.start()

    @classmethod
    def start(cls):
        cls.srv = server.make_server(PORT, cls.db)
        cls.th = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.th.start()

    @classmethod
    def stop(cls):
        cls.srv.shutdown(); cls.srv.server_close(); server.Handler.db.close()

    @classmethod
    def tearDownClass(cls):
        cls.stop()

    def req(self, method, path, body=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
        h = {"Host": f"127.0.0.1:{PORT}"}
        if isinstance(body, dict):
            body = json.dumps(body); h["Content-Type"] = "application/json"
        h.update(headers or {})
        c.request(method, path, body=body, headers=h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, r.getheader("Content-Type"), data

    def test_static_and_data(self):
        for p in ("/", "/static/app.js", "/static/i18n.js", "/static/style.css", "/data/source.json", "/api/state",
                  "/data/content/ch02.json", "/data/translations/ch02.json"):
            s, _, _ = self.req("GET", p)
            self.assertEqual(s, 200, p)

    def test_pdf(self):
        s, ct, data = self.req("GET", "/pdf/comptia")
        self.assertEqual((s, ct), (200, "application/pdf"))
        self.assertTrue(data.startswith(b"%PDF"))

    def test_path_traversal_blocked(self):
        for p in ("/static/../server.py", "/static/..%2fserver.py", "/pdf/../server.py", "/data/content/../../server.py",
                  "/data/study.sqlite", "/server.py", "/pdf/x"):
            s, _, _ = self.req("GET", p)
            self.assertEqual(s, 404, p)

    def test_bad_host_rejected(self):  # DNS rebinding protection
        s, _, _ = self.req("GET", "/api/state", headers={"Host": "evil.example:8765"})
        self.assertEqual(s, 403)

    def test_post_rules(self):
        s, _, _ = self.req("POST", "/api/lesson", body='{"lesson_id":"L001"}', headers={"Content-Type": "text/plain"})
        self.assertEqual(s, 415)
        s, _, _ = self.req("POST", "/api/lesson", {"lesson_id": "L001", "studied": True}, headers={"Origin": "http://evil.example"})
        self.assertEqual(s, 403)
        s, _, _ = self.req("POST", "/api/lesson", {"lesson_id": "../x", "studied": True})
        self.assertEqual(s, 400)
        s, _, _ = self.req("POST", "/api/settings", {"key": "not_allowed", "value": 1})
        self.assertEqual(s, 400)

    def test_progress_persists_after_restart(self):
        self.assertEqual(self.req("POST", "/api/lesson", {"lesson_id": "L007", "studied": True})[0], 200)
        self.req("POST", "/api/note", {"lesson_id": "L007", "body": "ghi chú <script>alert(1)</script> 日本語"})
        type(self).stop(); type(self).start()
        st = json.loads(self.req("GET", "/api/state")[2])
        self.assertIn("L007", [p["lesson_id"] for p in st["progress"] if p["studied"]])
        self.assertTrue(any("日本語" in n["body"] for n in st["notes"]))

    def test_srs_schedule(self):
        c1 = json.loads(self.req("POST", "/api/srs", {"card_id": "term-vi:L009:Integrity", "rating": "good"})[2])["card"]
        c2 = json.loads(self.req("POST", "/api/srs", {"card_id": "term-vi:L009:Integrity", "rating": "good"})[2])["card"]
        c3 = json.loads(self.req("POST", "/api/srs", {"card_id": "term-vi:L009:Integrity", "rating": "again"})[2])["card"]
        self.assertEqual((c1["interval"], c2["interval"], c3["interval"]), (1, 3, 0))
        self.assertEqual(c3["lapses"], 1)
        self.assertEqual(self.req("POST", "/api/srs", {"card_id": "x", "rating": "bogus"})[0], 400)

    def test_attempts_and_exam(self):
        body = {"mode": "exam", "items": [{"question_id": "L009-Q1", "chosen": [1], "correct": True},
                                          {"question_id": "L010-Q1", "chosen": [0], "correct": False}],
                "exam": {"total": 2, "correct": 1, "duration_sec": 30, "by_domain": {"1": {"n": 2, "ok": 1}}}}
        self.assertEqual(self.req("POST", "/api/attempts", body)[0], 200)
        st = json.loads(self.req("GET", "/api/state")[2])
        qs = {q["question_id"]: q for q in st["question_stats"]}
        self.assertEqual(qs["L010-Q1"]["last"], 0)
        self.assertTrue(st["exams"])

    def test_search(self):
        for q in ("phishing", "SIEM", "AI", "機密性"):
            s, _, data = self.req("GET", "/api/search?q=" + __import__("urllib.parse").parse.quote(q))
            self.assertEqual(s, 200)
            self.assertTrue(json.loads(data)["results"], q)

    def test_backup_and_bad_restore(self):
        s, _, data = self.req("GET", "/api/backup")
        self.assertEqual(s, 200)
        self.assertTrue(data.startswith(b"SQLite format 3"))
        s, _, _ = self.req("POST", "/api/restore", body=b"not a db", headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(s, 400)
        s, _, _ = self.req("POST", "/api/restore", body=data, headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(s, 200)


class SearchFallbackTest(unittest.TestCase):
    """Older SQLite (e.g. some macOS Python builds) has no FTS5 trigram -> LIKE fallback must still work."""

    def test_fallback_search(self):
        os.environ["STUDYHUB_NO_FTS"] = "1"
        try:
            idx = server.SearchIndex()
        finally:
            del os.environ["STUDYHUB_NO_FTS"]
        self.assertFalse(idx.fts)
        for q in ("phishing", "SIEM", "AI", "機密性"):
            res = idx.search(q)
            self.assertTrue(res, q)
            self.assertTrue(any("[[" in r["snippet"] or q.lower() in r["title"].lower() for r in res), q)

    def test_fts_used_when_available(self):
        self.assertTrue(server.SearchIndex().fts)


class TranslationCheckTest(unittest.TestCase):
    EN = "Four nines, 99.99 percent, allows about 52.6 minutes of downtime per year under the SLA."

    def setUp(self):
        import translate_tool
        self.T = translate_tool

    def test_good_line(self):
        ja = "フォーナイン（99.99パーセント）では、SLAの下で年間約52.6分のダウンタイムが許容されます。"
        vi = "Bốn số chín, 99,99 phần trăm, cho phép khoảng 52,6 phút ngừng hoạt động mỗi năm theo SLA."
        self.assertEqual(self.T.check_line(self.EN, ja, vi), [])

    def test_lost_number_and_acronym(self):
        ja = "フォーナインでは、年間約52分のダウンタイムが許容されます。"
        vi = "Bốn số chín cho phép khoảng 52,6 phút ngừng hoạt động mỗi năm theo SLA."
        errs = " ".join(self.T.check_line(self.EN, ja, vi))
        self.assertIn("ja lost numbers", errs)
        self.assertIn("ja lost terms ['SLA']", errs)
        self.assertIn("vi lost numbers", errs)

    def test_not_japanese_and_missing(self):
        errs = self.T.check_line(self.EN, self.EN, "")
        self.assertIn("vi missing", errs)
        errs = self.T.check_line(self.EN, self.EN, self.EN)
        self.assertTrue(any("no Japanese" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
