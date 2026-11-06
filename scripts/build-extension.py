"""Package extension/ into src/web/public/signalforge-capture.zip so the web app
can offer it as a download (Settings → Chrome extension). Run by `npm run build`."""
import pathlib
import zipfile

root = pathlib.Path(__file__).resolve().parent.parent
src = root / "extension"
out = root / "src" / "web" / "public" / "signalforge-capture.zip"
out.parent.mkdir(parents=True, exist_ok=True)

files = sorted(p for p in src.rglob("*") if p.is_file() and p.name != ".DS_Store" and not p.name.endswith((".md",)) and p.suffix != ".zip")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for p in files:
        # Top-level folder so "Load unpacked" can point at the extracted folder.
        z.write(p, pathlib.Path("signalforge-capture") / p.relative_to(src))
print(f"{out.relative_to(root)}: {len(files)} files, {out.stat().st_size // 1024} KB")
