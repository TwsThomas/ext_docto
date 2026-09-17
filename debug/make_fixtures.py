"""Extract REAL fixtures from the recorded session, so tests assert against reality."""
import json
import os
import re

BASE = "/Users/t.schmitt/Documents/Python/ext_docto"
HAR = f"{BASE}/data/Docto_nav/www.doctolib.fr.har"
HTML = f"{BASE}/data/Docto_nav/Masseur-kinésithérapeute ostéopathe à 75011.html"
OUT = f"{BASE}/tests/fixtures"
os.makedirs(OUT, exist_ok=True)

d = json.load(open(HAR, encoding="utf-8"))
entries = d["log"]["entries"]


def write(name, obj):
    path = os.path.join(OUT, name)
    with open(path, "w", encoding="utf-8") as f:
        if isinstance(obj, str):
            f.write(obj)
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1)
    print(f"  wrote {name} ({os.path.getsize(path)} bytes)")


# 1. one real provider from hcp/search
for e in entries:
    if "hcp/search" in e["request"]["url"]:
        j = json.loads(e["response"]["content"]["text"])
        write("search_response.json", j)
        write("search_request.json", json.loads(e["request"]["postData"]["text"]))
        write("provider.json", j["healthcareProviders"][0])
        break

# 2. the three real availability shapes
shapes = {"avail_with_slots.json": None, "avail_next_slot.json": None, "avail_none.json": None}
for e in entries:
    if "availabilities.json" not in e["request"]["url"]:
        continue
    j = json.loads(e["response"]["content"]["text"])
    if shapes["avail_with_slots.json"] is None and j.get("total"):
        shapes["avail_with_slots.json"] = j
    elif shapes["avail_next_slot.json"] is None and j.get("next_slot"):
        shapes["avail_next_slot.json"] = j
    elif shapes["avail_none.json"] is None and j.get("total") == 0 and not j.get("next_slot"):
        shapes["avail_none.json"] = j
for k, v in shapes.items():
    if v is not None:
        write(k, v)
    else:
        print(f"  !! missing shape {k}")

# 3. the inline page-state script (window.place / window.keyword) from the real page
soup_html = open(HTML, encoding="utf-8").read()
m = re.search(r"<script[^>]*>(?:(?!</script>).)*?window\.place\s*=.*?</script>", soup_html, re.S)
write("page_state.html", m.group(0) if m else "<html></html>")
