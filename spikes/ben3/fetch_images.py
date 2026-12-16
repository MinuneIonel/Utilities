"""Collects test photos: scikit-image's sample photos plus any URLs in images.txt."""
import sys
import urllib.request
from pathlib import Path

from PIL import Image
from skimage import data

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
for name in ["astronaut", "chelsea", "coffee", "rocket", "hubble_deep_field"]:
    try:
        Image.fromarray(getattr(data, name)()).save(out / f"{name}.png")
    except Exception as e:  # some need a download from GitHub; skip if it fails
        print("skip", name, e)
lst = Path(__file__).with_name("images.txt")
if lst.exists():
    for line in lst.read_text().split():
        if not line.startswith("http"):
            continue
        dest = out / line.rsplit("/", 1)[-1].split("?")[0]
        try:
            req = urllib.request.Request(line, headers={"User-Agent": "toolbox-ben3-spike/1.0"})
            dest.write_bytes(urllib.request.urlopen(req, timeout=60).read())
        except Exception as e:
            print("skip", line, e)
print(sorted(p.name for p in out.iterdir()))
