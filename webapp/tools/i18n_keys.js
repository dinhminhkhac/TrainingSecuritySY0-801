// Lists every UI string key used by app.js / index.html and reports keys missing from static/i18n.js.
// Run from webapp folder:  node tools/i18n_keys.js
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const js = fs.readFileSync(path.join(root, "static", "app.js"), "utf8");
const html = fs.readFileSync(path.join(root, "static", "index.html"), "utf8");
const keys = new Set();
for (const m of js.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse('"' + m[1] + '"'));
const decks = js.match(/const DECKS = \{([\s\S]*?)\};/)[1];
for (const m of decks.matchAll(/: "([^"]+)"/g)) keys.add(m[1]);
const themes = js.match(/const THEMES = (\[[^\n]*\]);/)[1];
for (const [, l] of JSON.parse(themes)) keys.add(l);
for (const k of ["Quên", "Khó", "Nhớ", "Dễ"]) keys.add(k);
for (const m of html.matchAll(/data-i18n(?:-title|-placeholder)?="([^"]+)"/g)) keys.add(m[1].replace(/&amp;/g, "&"));

let dict = null;
try {
  const src = fs.readFileSync(path.join(root, "static", "i18n.js"), "utf8");
  dict = new Function(src + "; return I18N;")();
} catch (e) { /* not written yet */ }
if (!dict) { console.log(JSON.stringify([...keys], null, 1)); process.exit(0); }
let bad = 0;
for (const lang of ["en", "ja"]) {
  const missing = [...keys].filter((k) => !(k in dict[lang]));
  const extra = Object.keys(dict[lang]).filter((k) => !keys.has(k));
  const ph = [...keys].filter((k) => k in dict[lang] && JSON.stringify((k.match(/\{\w+\}/g) || []).sort()) !== JSON.stringify((dict[lang][k].match(/\{\w+\}/g) || []).sort()));
  console.log(`${lang}: keys=${keys.size} missing=${missing.length} unused=${extra.length} placeholder-mismatch=${ph.length}`);
  missing.forEach((k) => console.log("  MISSING", k));
  ph.forEach((k) => console.log("  PLACEHOLDER", k));
  bad += missing.length + ph.length;
}
process.exit(bad ? 1 : 0);
