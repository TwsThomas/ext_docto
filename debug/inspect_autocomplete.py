"""Inspect the autocomplete endpoint: can we resolve keyword+location -> place object?"""
import json

HAR = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
d = json.load(open(HAR, encoding="utf-8"))

n = 0
for e in d["log"]["entries"]:
    u = e["request"]["url"]
    if "autocomplete" in u or "place_autocomplete" in u:
        n += 1
        txt = e["response"].get("content", {}).get("text")
        print("=" * 95)
        print(f"[{n}] {e['request']['method']} {u[:190]}")
        print("STATUS:", e["response"]["status"], "| bodylen:", len(txt) if txt else None)
        pd = e["request"].get("postData", {}).get("text")
        if pd:
            print("POST DATA:", pd[:300])
        if txt:
            try:
                j = json.loads(txt)
                print("TYPE:", type(j).__name__)
                if isinstance(j, dict):
                    print("KEYS:", list(j.keys()))
                    for k, v in j.items():
                        if isinstance(v, list) and v and isinstance(v[0], dict):
                            print(f"  list '{k}': {len(v)} items; item keys: {list(v[0].keys())}")
                            print("  FIRST ITEM:", json.dumps(v[0], ensure_ascii=False)[:900])
                elif isinstance(j, list) and j:
                    print("FIRST ITEM:", json.dumps(j[0], ensure_ascii=False)[:900])
            except Exception as ex:
                print("not json:", ex, txt[:300])
        if n >= 3:
            break
