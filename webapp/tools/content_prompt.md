# Rules for generating learning content (one JSON file per chapter)

Input : `data/chapters_text/<chNN>.txt` — the ORIGINAL English text (single source of truth).
Output: `data/content/<chNN>.json` — UTF-8, valid JSON, exactly the schema below.

## Absolute rules (content is auto-validated; violating items are DROPPED)
1. Use ONLY facts stated in that lesson's text. No outside knowledge, no extra examples, no numbers/names that are not in the text. If the lesson does not state something, do not say it.
2. `source_quote` = text copied **character-for-character** from ONE bullet line (or one paragraph line) of the SAME lesson, at least 12 characters, without the leading "- ". It must prove the item (the term definition / the vocab usage / the correct answer). Do not join two bullets. Do not paraphrase. Do not add "..." .
3. Term `en` must be written exactly as it appears in the lesson text (same spelling; case may differ).
4. Vocab `word` must appear inside its own `source_quote`.
5. Skip lessons titled "Section Review" (reflection prompts only). Every other lesson of the chapter MUST be present.
6. Japanese = natural business/technical Japanese (use the standard Japanese IT term, e.g. 機密性, 多要素認証). Vietnamese = natural Vietnamese (keep the English term in parentheses when useful).

## Per lesson
- `summary_vi`: 3–5 short bullet strings in Vietnamese restating the lesson's key points (no new facts).
- `summary_ja`: the same points in Japanese.
- `terms`: 3–6 key security terms of the lesson (fewer if the lesson really has fewer):
  `en`, `ja` (Japanese term), `vi` (short Vietnamese meaning), `def_en` (1–2 sentences, based on the text), `def_ja`, `def_vi`, `source_quote`.
- `vocab`: 2–4 general (non-acronym, non-trivial) English words/phrases worth learning for an intermediate learner
  (e.g. "mitigate", "leverage", "in tandem"): `word`, `ipa` (US IPA, e.g. "/ˈmɪtɪˌɡeɪt/"), `pos` (noun/verb/adj/adv/phrase),
  `vi`, `ja` (meaning in this context), `source_quote` (the sentence where it appears).
- `questions`: 2–3 exam-style questions in English, answerable ONLY from this lesson:
  `type` "single" (exactly 1 correct) or "multi" (2 correct, stem says "Select TWO"), `stem`, `choices` (4 options; 5 allowed for multi),
  `answer` (0-based indexes of correct choices), `explain_vi` (why the answer is correct, Vietnamese),
  `choice_notes_vi` (one short Vietnamese note per choice, same order, saying why it is right/wrong),
  `source_quote` (the line that proves the correct answer).
  Prefer scenario-style stems ("A security analyst notices…") when the lesson supports it. Wrong options must be plausible but clearly wrong according to the text. Vary the position of the correct answer.

## Schema
```json
{
  "schema_version": 1,
  "chapter": "ch02",
  "lessons": [
    {
      "lesson_id": "L006",
      "summary_vi": ["..."],
      "summary_ja": ["..."],
      "terms": [{"en": "", "ja": "", "vi": "", "def_en": "", "def_ja": "", "def_vi": "", "source_quote": ""}],
      "vocab": [{"word": "", "ipa": "", "pos": "", "vi": "", "ja": "", "source_quote": ""}],
      "questions": [{"type": "single", "stem": "", "choices": ["", "", "", ""], "answer": [2],
                     "explain_vi": "", "choice_notes_vi": ["", "", "", ""], "source_quote": ""}]
    }
  ]
}
```

## Self-check before finishing
Run `python -I tools/validate_content.py <chNN>` from the `webapp` folder. It prints every issue for your chapter
(indented lines under `[chNN]`); fix them in `data/content/<chNN>.json` (copy quotes exactly), and re-run until the chapter has 0 issues
(or only issues you cannot fix without inventing facts — then delete that item).
