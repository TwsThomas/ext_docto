"""Can we resolve a location string ('75011') into the `place` object hcp/search needs?"""
import json
import urllib.request
import urllib.error
from urllib.parse import urlencode

HAR = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
d = json.load(open(HAR, encoding="utf-8"))

print("=== HAR's place_autocomplete.json entry ===")
for e in d["log"]["entries"]:
    if "place_autocomplete" in e["request"]["url"]:
        print("URL:", e["request"]["url"][:400])
        txt = e["response"].get("content", {}).get("text")
        print("STATUS:", e["response"]["status"], "bodylen:", len(txt) if txt else None)
        if txt:
            print("BODY:", txt[:1200])
        break

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")


def get(label, url):
    req = urllib.request.Request(url, headers={
        "user-agent": UA, "accept": "application/json, text/plain, */*",
        "referer": "https://www.doctolib.fr/",
    })
    try:
        with urllib.request.urlopen(req, timeout=45) as r:
            txt = r.read().decode()
        print(f"\n{label}\n  HTTP {r.status} len={len(txt)}")
        try:
            j = json.loads(txt)
            if isinstance(j, list):
                print(f"  list of {len(j)}")
                if j:
                    print("  item keys:", list(j[0].keys()) if isinstance(j[0], dict) else type(j[0]))
                    print("  FIRST:", json.dumps(j[0], ensure_ascii=False)[:1000])
            elif isinstance(j, dict):
                print("  keys:", list(j.keys()))
                print("  BODY:", json.dumps(j, ensure_ascii=False)[:1000])
        except Exception:
            print("  raw:", txt[:400])
    except urllib.error.HTTPError as ex:
        print(f"\n{label}\n  HTTP {ex.code}: {ex.read()[:200]}")
    except Exception as ex:
        print(f"\n{label}\n  FAIL {type(ex).__name__}: {ex}")


get("A: query=75011", "https://www.doctolib.fr/patient_app/place_autocomplete.json?" + urlencode({"query": "75011"}))
get("B: query=75011 Paris", "https://www.doctolib.fr/patient_app/place_autocomplete.json?" + urlencode({"query": "75011 Paris"}))
