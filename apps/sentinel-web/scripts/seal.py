"""Pack only the reviewed Sentinel Web source and assets as deterministic bytes."""
import gzip
import hashlib
import io
from pathlib import Path
import tarfile

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    ".gitignore", "OPERATIONS.md", "api/publish.mjs", "api/state.mjs", "asset-manifest.json",
    "lib/blob-store.mjs", "lib/handlers.mjs", "lib/json-body.mjs", "lib/snapshot.mjs",
    "package.json", "public/assets/Inter-OFL.txt", "public/assets/favicon.png",
    "public/assets/inter-roman-latin.woff2", "public/assets/sentinel-optical-unit.webp",
    "public/index.html", "public/sentinel.css", "public/sentinel.mjs", "scripts/build.mjs",
    "scripts/publish-once.mjs", "scripts/seal.py", "test/sentinel-web.test.mjs", "vercel.json",
)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def seal():
    files = {}
    for name in FILES:
        path = ROOT / name
        if path.resolve() != path or not path.is_file():
            raise ValueError("Source file missing or redirected")
        files[name] = path.read_bytes()
    checksums = "".join(f"{digest(content)}  {name}\n" for name, content in sorted(files.items())).encode()
    files["SHA256SUMS"] = checksums
    plain = io.BytesIO()
    with tarfile.open(fileobj=plain, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, content in sorted(files.items()):
            info = tarfile.TarInfo(f"sentinel-web/{name}")
            info.mode, info.size = 0o444, len(content)
            archive.addfile(info, io.BytesIO(content))
    sealed = io.BytesIO()
    with gzip.GzipFile(filename="", fileobj=sealed, mode="wb", mtime=0, compresslevel=9) as archive:
        archive.write(plain.getvalue())
    out = ROOT / ".artifacts"
    out.mkdir(exist_ok=True)
    bundle = out / "sentinel-web-review-r1.tar.gz"
    for path, content in (
        (ROOT / "SHA256SUMS", checksums),
        (bundle, sealed.getvalue()),
        (bundle.with_name(bundle.name + ".sha256"), f"{digest(sealed.getvalue())}  {bundle.name}\n".encode()),
    ):
        if path.exists():
            if path.is_symlink() or path.read_bytes() != content:
                raise ValueError(f"Conflicting artifact: {path.name}")
        else:
            with path.open("xb") as file:
                file.write(content)
    print(f"{bundle.name} {digest(sealed.getvalue())}")


if __name__ == "__main__":
    seal()
