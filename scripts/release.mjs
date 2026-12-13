// Version bump + release.
//
//   node scripts/release.mjs minor   new features      0.1.4 -> 0.2.0
//   node scripts/release.mjs patch   small changes     0.1.4 -> 0.1.5
//   add --no-push to only commit and tag locally
//
// Updates the version in package.json, package-lock.json, tauri.conf.json,
// Cargo.toml and Cargo.lock, commits, tags vX.Y.Z and pushes: the tag starts
// .github/workflows/release.yml, which builds the installers into a draft
// GitHub release.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const kind = process.argv[2];
const push = !process.argv.includes("--no-push");
if (kind !== "minor" && kind !== "patch") {
  console.error("Uso: node scripts/release.mjs <minor|patch> [--no-push]");
  process.exit(1);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

if (git("status", "--porcelain")) {
  console.error("Ci sono modifiche non salvate in git: fai prima il commit.");
  process.exit(1);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const [maj, min, pat] = pkg.version.split(".").map(Number);
const next = kind === "minor" ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
const old = pkg.version;

const edit = (file, fn) => {
  const before = readFileSync(file, "utf8");
  const after = fn(before);
  if (after === before) throw new Error(`versione non trovata in ${file}`);
  writeFileSync(file, after);
};
const q = old.replace(/\./g, "\\.");
edit("package.json", (s) => s.replace(new RegExp(`("version":\\s*")${q}"`), `$1${next}"`));
// package-lock.json: the root entry and packages[""]
edit("package-lock.json", (s) => {
  const j = JSON.parse(s);
  j.version = next;
  if (j.packages?.[""]) j.packages[""].version = next;
  return JSON.stringify(j, null, 2) + "\n";
});
edit("src-tauri/tauri.conf.json", (s) => s.replace(new RegExp(`("version":\\s*")${q}"`), `$1${next}"`));
edit("src-tauri/Cargo.toml", (s) => s.replace(new RegExp(`^version = "${q}"`, "m"), `version = "${next}"`));
edit("src-tauri/Cargo.lock", (s) =>
  s.replace(new RegExp(`(name = "cartigliopdf"\\r?\\nversion = ")${q}"`), `$1${next}"`),
);

const files = ["package.json", "package-lock.json", "src-tauri/tauri.conf.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"];
git("add", ...files);
const trailer = process.env.RELEASE_TRAILER; // e.g. a Co-Authored-By line
git("commit", "-q", "-m", `Release ${next}`, ...(trailer ? ["-m", trailer] : []));
git("tag", "-a", `v${next}`, "-m", `CartiglioPDF ${next}`);
console.log(`${old} -> ${next}, tag v${next}`);
if (push) {
  execFileSync("git", ["push", "--follow-tags", "origin", "HEAD"], { stdio: "inherit" });
  console.log("Inviato: GitHub Actions prepara la release (bozza) con gli installer.");
}
