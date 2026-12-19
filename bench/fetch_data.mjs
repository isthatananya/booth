// Fetches the source/reference pairs for the translation benchmark.
//
// FLEURS is read-aloud FLORES sentences: its test split is FLORES-200 devtest.
// FLoRes-200 text is gated on HuggingFace and the FLEURS parquet embeds ~400 MB
// of audio per language, so we use the public FLORES-101 devtest tarball
// instead — the same English Wikipedia sentences and the same professional
// Hindi/Bengali/Spanish references for the languages we benchmark.
// Lines are 1:1 aligned across languages; verified at fetch time.
//
// Output: bench/data/<lang>.jsonl, one {"i", "source", "reference"} per line.
import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "data");
const TARBALL =
  process.env.FLORES_URL ?? "https://dl.fbaipublicfiles.com/flores101/dataset/flores101_dataset.tar.gz";
const LANGS = { hi: "hin", bn: "ben", es: "spa" };
const EN = "eng";
const MAX = Number(process.argv[2] ?? 200); // sentences per language, 1..1012

const tmp = join(tmpdir(), `flores-${Date.now()}`);
await mkdir(tmp, { recursive: true });
await mkdir(DATA, { recursive: true });
try {
  const gz = join(tmp, "f.tar.gz");
  console.error(`downloading ${TARBALL}`);
  await pipeline(Readable.fromWeb((await fetch(TARBALL)).body), createWriteStream(gz));

  const files = [EN, ...Object.values(LANGS)].map((c) => `flores101_dataset/devtest/${c}.devtest`);
  // cwd=tmp so tar never sees a Windows drive-letter -C path (GNU tar reads it as a host).
  const tar = spawnSync("tar", ["-xzf", "f.tar.gz", ...files], { cwd: tmp, stdio: "inherit" });
  if (tar.status !== 0) throw new Error(`tar failed (${tar.status})`);

  const read = async (code) => {
    const raw = await readFile(join(tmp, "flores101_dataset", "devtest", `${code}.devtest`), "utf8");
    return raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  };
  const eng = await read(EN);
  for (const [lang, code] of Object.entries(LANGS)) {
    const refs = await read(code);
    if (refs.length !== eng.length) throw new Error(`${lang}: ${refs.length} refs vs ${eng.length} sources`);
    let n = 0;
    const lines = [];
    for (let i = 0; i < eng.length && n < MAX; i++) {
      if (!refs[i].trim()) continue;
      lines.push(JSON.stringify({ i, source: eng[i], reference: refs[i] }));
      n++;
    }
    await writeFile(join(DATA, `${lang}.jsonl`), lines.join("\n") + "\n");
    console.error(`wrote bench/data/${lang}.jsonl (${n} pairs)`);
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}
