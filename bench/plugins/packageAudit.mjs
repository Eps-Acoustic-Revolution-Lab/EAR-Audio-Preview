/** Measure the downloaded archives, retaining the repository bundle-size units. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
if (!process.argv[2])
  throw new Error("Supply the external benchmark work directory");
const base = path.resolve(process.argv[2]);
const script = `import json,zipfile,hashlib,gzip,sys,os,datetime
from pathlib import Path
root,base=Path(sys.argv[1]),Path(sys.argv[2])
pkg=json.loads((root/'package.json').read_text())
ear_version=pkg['version']
ear_vsix=Path(os.environ['EAR_VSIX_PATH']) if os.environ.get('EAR_VSIX_PATH') else root/f"ear-audio-preview-{ear_version}.vsix"
catalog=json.loads((root/'doc/metrics/plugin-catalog.json').read_text())
paths=[('Eps-Acoustic-Revolution-Lab.ear-audio-preview',ear_version,ear_vsix)]+[(e['id'],e['version'],base/'vsix'/f"{e['id']}-{e['version']}.vsix") for e in catalog['entries']]
rows=[]
for id,version,p in paths:
 b=p.read_bytes()
 with zipfile.ZipFile(p) as z:
  assert z.testzip() is None
  files=[x for x in z.infolist() if not x.is_dir()]
  code=[x for x in files if x.filename.endswith(('.js','.cjs','.mjs','.wasm'))]
  rows.append(dict(id=id,version=version,archiveBytes=len(b),archiveSha256=hashlib.sha256(b).hexdigest(),installedArchiveBytes=sum(x.file_size for x in files),fileCount=len(files),codeAndWasmBytes=sum(x.file_size for x in code),codeAndWasmGzipBytes=sum(len(gzip.compress(z.read(x),compresslevel=9,mtime=0)) for x in code),codeAndWasmFiles=[dict(path=x.filename,bytes=x.file_size) for x in code]))
rust_bin=Path(os.environ.get('EAR_ENGINE_BIN') or str(root/'rust/target/release/ear-engine'))
rust_meta=None
if rust_bin.is_file():
 rb=rust_bin.read_bytes()
 rust_meta=dict(path=str(rust_bin.relative_to(root)) if root in rust_bin.parents else str(rust_bin),bytes=len(rb),sha256=hashlib.sha256(rb).hexdigest(),note='Optional platform-native Rust sidecar binary (not bundled inside the universal VSIX archive).')
print(json.dumps(dict(date=datetime.datetime.now(datetime.timezone.utc).date().isoformat(),method='Actual downloaded pinned VSIX packages; all ZIP entries CRC checked. InstalledArchiveBytes sums every entry uncompressed size. Code/WASM metric includes shipped js/cjs/mjs/wasm files, each gzip level9 separately; excludes source maps, editor RAM, and post-install lazy assets.',rustEngineNativeBinary=rust_meta,packages=rows),indent=2))`;
const report = execFileSync("python3", ["-c", script, root, base], {
  encoding: "utf8",
  maxBuffer: 8 * 1024 * 1024,
});
const save = process.argv.indexOf("--save");
if (save >= 0)
  fs.writeFileSync(path.resolve(process.argv[save + 1]), report + "\n");
for (const p of JSON.parse(report).packages)
  console.log(
    `${p.id}: VSIX ${p.archiveBytes} bytes; unpacked ${p.installedArchiveBytes} bytes; ${p.fileCount} files`,
  );
