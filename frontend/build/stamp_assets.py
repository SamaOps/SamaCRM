"""Stamps index.html asset URLs with a content hash (?v=<hash>) so browsers can cache them for a
year and still pick up every change immediately. Run by build.sh; safe to run repeatedly."""
import hashlib
import re
from pathlib import Path

FRONTEND = Path(__file__).resolve().parent.parent
ASSETS = ["css/tailwind.css", "css/style.css", "js/api.js", "js/app.js"]

html_path = FRONTEND / "index.html"
html = html_path.read_text()
for rel in ASSETS:
    digest = hashlib.sha1((FRONTEND / rel).read_bytes()).hexdigest()[:10]
    html, n = re.subn(r'(/' + re.escape(rel) + r'\?v=)[^"]*', r'\g<1>' + digest, html)
    if n == 0:
        raise SystemExit(f"index.html does not reference /{rel}?v=")
    print(f"{rel}: v={digest}")
html_path.write_text(html)
