"""
Builds the standalone GitHub Pages PWA (`docs/index.html` and `docs/manifest.json`)
directly from the canonical `gas/` UI templates so there is zero duplicated code.
"""
import json
from pathlib import Path

ROOT = Path(r"d:\AMR\mymoney")
GAS_DIR = ROOT / "gas"
DOCS_DIR = ROOT / "docs"


def build() -> None:
    DOCS_DIR.mkdir(parents=True, exist_ok=True)

    index_src = (GAS_DIR / "Index.html").read_text(encoding="utf-8")
    styles_src = (GAS_DIR / "Styles.html").read_text(encoding="utf-8")
    client_src = (GAS_DIR / "Client.html").read_text(encoding="utf-8")

    # Replace Google Apps Script server-side template tags
    out = index_src.replace("<?!= include('Styles'); ?>", styles_src)
    out = out.replace("<?!= include('Client'); ?>", client_src)
    out = out.replace(
        "<?!= typeof IS_TRUSTED_HOST !== 'undefined' && IS_TRUSTED_HOST ? 'true' : 'false' ?>",
        "false",
    )
    # Inject PWA manifest link into head
    out = out.replace(
        "<title>",
        '<link rel="manifest" href="manifest.json" />\n  <title>',
    )

    (DOCS_DIR / "index.html").write_text(out, encoding="utf-8")

    manifest = {
        "name": "حساباتي الذكية — الإدخال الصوتي والداشبورد",
        "short_name": "حساباتي",
        "start_url": "./index.html",
        "display": "standalone",
        "background_color": "#f1f5f9",
        "theme_color": "#0f4c81",
        "lang": "ar",
        "dir": "rtl",
    }
    (DOCS_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Built {DOCS_DIR / 'index.html'} ({len(out)} bytes)")


if __name__ == "__main__":
    build()
