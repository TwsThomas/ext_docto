"""Inspect the availability/search XHR traffic captured in the HAR."""
import json
from collections import Counter

PATH = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
d = json.load(open(PATH, encoding="utf-8"))
entries = d["log"]["entries"]

print("total entries:", len(entries))

xhr = [e for e in entries if e["_resourceType"] in ("xhr", "fetch")] if "_resourceType" in entries[0] else []
if xhr:
    print("\n--- XHR/fetch endpoints ---")
    for k, v in Counter(e["request"]["url"].split("?")[0] for e in xhr).most_common(40):
        print(f"{v:4d}  {k}")

print("\n" + "=" * 90)
print("availabilities.json entries")
print("=" * 90)
n = 0
for e in entries:
    u = e["request"]["url"]
    if "availabilities.json" in u:
        n += 1
        txt = e["response"].get("content", {}).get("text")
        print(f"\n[{n}] {e['request']['method']} status={e['response']['status']} bodylen={len(txt) if txt else None}")
        print("URL:", u[:400])
        if n == 1 and txt:
            print("\n--- BODY (first 4000) ---")
            print(txt[:4000])
        if n == 2 and txt:
            print("\n--- BODY #2 (first 2500) ---")
            print(txt[:2500])
