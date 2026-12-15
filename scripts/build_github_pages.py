"""
Builds the standalone GitHub Pages PWA (`docs/index.html`, `docs/manifest.json`,
`docs/sw.js`, and PNG app icons) directly from the canonical `gas/` UI templates.
"""
import hashlib
import json
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(r"d:\AMR\mymoney")
GAS_DIR = ROOT / "gas"
DOCS_DIR = ROOT / "docs"


def generate_png_icon(size: int, dest: Path) -> None:
    """Render a clean antialiased app icon PNG for browser favicons and mobile home screens."""
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Gradient rounded background (#0f4c81 -> #0f766e)
    bg = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    bg_draw = ImageDraw.Draw(bg)
    for y in range(s):
        t = y / max(s - 1, 1)
        r = int(15 * (1 - t) + 15 * t)
        g = int(76 * (1 - t) + 118 * t)
        b = int(129 * (1 - t) + 110 * t)
        bg_draw.line([(0, y), (s, y)], fill=(r, g, b, 255))

    mask = Image.new("L", (s, s), 0)
    mask_draw = ImageDraw.Draw(mask)
    pad = int(s * 0.04)
    radius = int(s * 0.22)
    mask_draw.rounded_rectangle([pad, pad, s - pad, s - pad], radius=radius, fill=255)
    img.paste(bg, (0, 0), mask)

    # Wallet body
    wx0, wy0, wx1, wy1 = int(s * 0.18), int(s * 0.34), int(s * 0.82), int(s * 0.78)
    draw.rounded_rectangle(
        [wx0, wy0, wx1, wy1],
        radius=int(s * 0.1),
        fill=(255, 255, 255, 45),
        outline=(255, 255, 255, 190),
        width=max(2, int(s * 0.025)),
    )

    # Golden coin badge on top-center
    cx, cy = int(s * 0.44), int(s * 0.36)
    cr = int(s * 0.17)
    draw.ellipse(
        [cx - cr, cy - cr, cx + cr, cy + cr],
        fill=(250, 204, 21, 255),
        outline=(255, 255, 255, 255),
        width=max(2, int(s * 0.025)),
    )
    # Inner coin ring
    ir = int(cr * 0.65)
    draw.ellipse(
        [cx - ir, cy - ir, cx + ir, cy + ir],
        outline=(146, 64, 14, 220),
        width=max(2, int(s * 0.02)),
    )

    # Wallet clasp + dot
    clx0, cly0, clx1, cly1 = int(s * 0.58), int(s * 0.48), int(s * 0.84), int(s * 0.65)
    draw.rounded_rectangle(
        [clx0, cly0, clx1, cly1],
        radius=int(s * 0.085),
        fill=(15, 76, 129, 255),
        outline=(255, 255, 255, 210),
        width=max(2, int(s * 0.02)),
    )
    dx, dy, dr = int(s * 0.66), int(s * 0.565), int(s * 0.032)
    draw.ellipse([dx - dr, dy - dr, dx + dr, dy + dr], fill=(253, 224, 71, 255))

    final_img = img.resize((size, size), Image.Resampling.LANCZOS)
    final_img.save(dest, "PNG")


def extract_between(text: str, start_marker: str, end_marker: str) -> str:
    s_idx = text.index(start_marker) + len(start_marker)
    e_idx = text.index(end_marker)
    return text[s_idx:e_idx].strip()


def build() -> None:
    DOCS_DIR.mkdir(parents=True, exist_ok=True)

    generate_png_icon(192, DOCS_DIR / "icon-192.png")
    generate_png_icon(512, DOCS_DIR / "icon-512.png")
    generate_png_icon(64, DOCS_DIR / "favicon.png")

    # Sync canonical pure-JS parser core from Config.gs + ParserService.gs into ParserCore.html
    config_src = (GAS_DIR / "Config.gs").read_text(encoding="utf-8")
    parser_src = (GAS_DIR / "ParserService.gs").read_text(encoding="utf-8")
    shared_cfg = extract_between(config_src, "// === BEGIN SHARED CONFIG ===", "// === END SHARED CONFIG ===")
    shared_parser = extract_between(parser_src, "// === BEGIN SHARED CLIENT PARSER ===", "// === END SHARED CLIENT PARSER ===")
    parser_core_html = f"<script>\n{shared_cfg}\n\n{shared_parser}\n</script>\n"
    (GAS_DIR / "ParserCore.html").write_text(parser_core_html, encoding="utf-8")

    index_src = (GAS_DIR / "Index.html").read_text(encoding="utf-8")
    styles_src = (GAS_DIR / "Styles.html").read_text(encoding="utf-8")
    client_src = (GAS_DIR / "Client.html").read_text(encoding="utf-8")

    # Replace Google Apps Script server-side template tags
    out = index_src.replace("<?!= include('Styles'); ?>", styles_src)
    out = out.replace("<?!= include('ParserCore'); ?>", parser_core_html)
    out = out.replace("<?!= include('Client'); ?>", client_src)
    out = out.replace(
        "<?!= typeof IS_TRUSTED_HOST !== 'undefined' && IS_TRUSTED_HOST ? 'true' : 'false' ?>",
        "false",
    )

    # Replace data-URI favicon with clean dedicated icon files + PWA manifest
    icon_links = (
        '<link rel="manifest" href="manifest.json" />\n'
        '  <link rel="icon" type="image/svg+xml" href="icon.svg" />\n'
        '  <link rel="icon" type="image/png" sizes="192x192" href="icon-192.png" />\n'
        '  <link rel="apple-touch-icon" href="icon-192.png" />\n'
        '  <title>'
    )
    out = out.replace("<title>", icon_links, 1)
    # Remove the inline GAS data-URI link so browsers pick icon.svg / icon-192.png cleanly
    import re
    out = re.sub(r'\s*<link rel="icon" type="image/svg\+xml" href="data:image/svg\+xml,[^"]*"\s*/>\s*', "\n", out)

    (DOCS_DIR / "index.html").write_text(out, encoding="utf-8")

    build_hash = hashlib.sha256(out.encode("utf-8")).hexdigest()[:10]
    sw_code = f"""const CACHE_NAME = 'mymoney-pwa-{build_hash}';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './favicon.png'
];

self.addEventListener('install', (event) => {{
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).catch(() => {{}})
  );
}});

self.addEventListener('activate', (event) => {{
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
}});

function fetchWithTimeout(req, ms) {{
  return new Promise((resolve, reject) => {{
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(req).then((res) => {{ clearTimeout(timer); resolve(res); }}, (err) => {{ clearTimeout(timer); reject(err); }});
  }});
}}

self.addEventListener('fetch', (event) => {{
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  if (url.origin === self.location.origin) {{
    const isShellDoc = event.request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html') || url.pathname.endsWith('manifest.json');
    if (isShellDoc) {{
      event.respondWith(
        fetchWithTimeout(event.request, 2500)
          .then((res) => {{
            if (res && res.ok) {{
              const copy = res.clone();
              caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {{}});
            }}
            return res;
          }})
          .catch(() => caches.match(event.request).then((hit) => hit || caches.match('./index.html')))
      );
      return;
    }}
    event.respondWith(
      caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {{
        if (res && res.ok) {{
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {{}});
        }}
        return res;
      }}))
    );
    return;
  }}

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {{
    event.respondWith(
      caches.match(event.request).then((cached) => {{
        const net = fetch(event.request).then((res) => {{
          if (res && res.ok) {{
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {{}});
          }}
          return res;
        }}).catch(() => cached || Response.error());
        return cached || net;
      }})
    );
  }}
}});
"""
    (DOCS_DIR / "sw.js").write_text(sw_code, encoding="utf-8")

    manifest = {
        "name": "حساباتي الذكية — الإدخال الصوتي والداشبورد",
        "short_name": "حساباتي",
        "start_url": "./index.html",
        "scope": "./",
        "display": "standalone",
        "background_color": "#f1f5f9",
        "theme_color": "#0f4c81",
        "lang": "ar",
        "dir": "rtl",
        "icons": [
            {"src": "icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
            {"src": "icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
            {"src": "icon.svg", "sizes": "any", "type": "image/svg+xml"},
        ],
    }
    (DOCS_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Built {DOCS_DIR / 'index.html'} ({len(out)} bytes) + sw.js (cache {build_hash}) + PNG/SVG icons")


if __name__ == "__main__":
    build()
