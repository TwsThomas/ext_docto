"""Inspect the structured search APIs captured in the HAR."""
import json

PATH = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
d = json.load(open(PATH, encoding="utf-8"))
entries = d["log"]["entries"]


def body(e):
    return e["response"].get("content", {}).get("text")


for needle in ("hcp/search", "search_doctors.json"):
    for e in entries:
        u = e["request"]["url"]
        if needle in u:
            print("=" * 95)
            print("ENDPOINT:", needle)
            print("URL:", u[:300])
            print("METHOD:", e["request"]["method"], "STATUS:", e["response"]["status"])
            print("REQ HEADERS:", json.dumps(
                {h["name"]: h["value"][:60] for h in e["request"]["headers"]
                 if h["name"].lower() in ("accept", "content-type", "x-csrf-token", "cookie")}, indent=1))
            pd = e["request"].get("postData", {}).get("text")
            if pd:
                print("REQ BODY:", pd[:600])
            txt = body(e)
            print("BODY LEN:", len(txt) if txt else None)
            if txt:
                try:
                    j = json.loads(txt)
                    if isinstance(j, dict):
                        print("TOP-LEVEL KEYS:", list(j.keys()))
                        for k, v in j.items():
                            if isinstance(v, list) and v and isinstance(v[0], dict):
                                print(f"\n  list '{k}': {len(v)} items, item keys:")
                                print("   ", list(v[0].keys()))
                                print("\n  FIRST ITEM (pretty, truncated):")
                                print(json.dumps(v[0], indent=1, ensure_ascii=False)[:3000])
                except Exception as ex:
                    print("not json:", ex)
                    print(txt[:800])
            break
