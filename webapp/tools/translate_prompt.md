# Rules for the full translation (Japanese + Vietnamese)

Input : `data/translate_input/<chNN>.txt` — each line `[L006#3] English text`. Lines in parentheses like `(Key Takeaways)` are headings: do NOT translate them.
Output: `data/translations/<chNN>.json` — UTF-8 JSON (characters written directly, not \u-escaped):

```json
{"chapter": "ch02", "lessons": [
  {"lesson_id": "L006", "blocks": [
    {"i": 1, "ja": "…", "vi": "…"},
    {"i": 2, "ja": "…", "vi": "…"}
  ]}
]}
```
`i` = the number after `#`. Every numbered line of every lesson in the chapter must appear exactly once (including "Section Review" lessons).

## Translation rules (accuracy first — this is a study reference)
1. Translate the WHOLE line faithfully: same facts, same meaning, same scope. Do not summarise, shorten, add explanations, add examples, or "improve" the content. Do not merge or split lines.
2. Keep every number exactly as digits (99.9, 8.76, 2010, SHA-256, 750, 90). Do not convert to kanji numerals or words.
   Exception: amounts written with thousand/million/billion must be converted to the natural local form with the SAME value,
   e.g. "$2.9 billion" -> 「29億ドル」 / "2,9 tỷ USD"; "25 million" -> 「2,500万」 / "25 triệu". Never leave English words like "billion" in Japanese.
   Do not add 約 / khoảng / "about" unless the English says about/approximately/roughly/nearly.
3. Keep acronyms, product/standard names, protocol names, tool names, and code/commands in their original Latin form (CIA, MFA, NIST, AWS, PowerShell, Nmap, RAID 5, WPA3, port 443).
   You may add the local term next to them, e.g. "多要素認証（MFA）", "xác thực đa yếu tố (MFA)".
4. Security terms: Japanese = the standard term used in Japanese IT/security documents (機密性・完全性・可用性, 否認防止, 最小権限, ゼロトラスト).
   Vietnamese = the common Vietnamese term; when the Vietnamese term is not widely used, keep the English term, optionally with a short Vietnamese gloss in parentheses on first use in the line.
5. Japanese style: full sentences end in です・ます (e.g. 盗まれやすいです, 一般的です). Short label-style fragments (e.g. "Physical: …" lists) may stay as noun phrases, but never mix plain form (だ/である/〜やすい。) sentence endings with です・ます. Vietnamese: natural, neutral, written style.
6. Keep quotes, names of people/companies/places, and dates accurate. If something is ambiguous, translate literally rather than guessing.

## Self-check before finishing
Run from the `webapp` folder: `python -I tools/translate_tool.py validate <chNN>`.
It prints every problem line (missing line, lost number, lost acronym, suspicious length). Fix each one in your JSON and re-run until `issues=0`.
Never "fix" a check by changing the meaning; e.g. if a number was lost, put the number back into the translation.
