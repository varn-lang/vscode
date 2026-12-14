const fs = require("node:fs");
const path = require("node:path");

const REMOTE_TABLE = "https://raw.githubusercontent.com/varn-lang/varn/main/syntax/tokens.json";
const sibling = path.join(__dirname, "..", "..", "varn-lang", "syntax", "tokens.json");
const source = process.argv[2] || (fs.existsSync(sibling) ? sibling : REMOTE_TABLE);

const loadTable = async (location) =>
  /^https?:/.test(location)
    ? (await fetch(location)).json()
    : JSON.parse(fs.readFileSync(location, "utf8"));

const main = async () => {
const table = await loadTable(source);
const grammar = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "syntaxes", "vn.tmLanguage.json"), "utf8"),
);

const scopesByWord = new Map();
const collect = (node) => {
  if (Array.isArray(node)) return node.forEach(collect);
  if (!node || typeof node !== "object") return;
  for (const field of ["match", "begin", "end"]) {
    if (typeof node[field] !== "string") continue;
    const text = node[field].replace(/\[:[a-z]+:\]/g, "");
    for (const [word] of text.matchAll(/[A-Za-z_]+/g)) {
      if (!scopesByWord.has(word)) scopesByWord.set(word, new Set());
      scopesByWord.get(word).add(node.name || "");
    }
  }
  Object.values(node).forEach(collect);
};
collect(grammar.repository);

const known = new Set([...table.keywords, ...table.contextual_keywords]);
const missing = [...known].filter((word) => !scopesByWord.has(word)).sort();
const invented = [...scopesByWord]
  .filter(([word, scopes]) => /^[a-z]{3,}$/.test(word) && !known.has(word))
  .filter(([, scopes]) => [...scopes].some((scope) => /^keyword\.(control|operator\.(new|expression|type))/.test(scope)))
  .map(([word]) => word)
  .sort();

const problems = [];
if (missing.length) problems.push(`keywords the grammar never mentions: ${missing.join(" ")}`);
if (invented.length) problems.push(`words scoped as keywords that Varn does not have: ${invented.join(" ")}`);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("TextMate grammar and syntax/tokens.json agree");
};

main();
