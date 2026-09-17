"""Confirm pagination (total), and whether empty availability containers are unhydrated."""
import json
from bs4 import BeautifulSoup

HAR = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
HTML = (
    "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/"
    "Masseur-kinésithérapeute ostéopathe à 75011.html"
)

d = json.load(open(HAR, encoding="utf-8"))
for e in d["log"]["entries"]:
    if "hcp/search" in e["request"]["url"]:
        j = json.loads(e["response"]["content"]["text"])
        print("hcp/search URL   :", e["request"]["url"])
        print("hcp/search total :", j.get("total"))
        print("providers ret.   :", len(j.get("healthcareProviders", [])))
        pd = json.loads(e["request"]["postData"]["text"])
        print("body keys        :", list(pd.keys()))
        print("non-loc fields   :", {k: v for k, v in pd.items() if k not in ("location", "keyword")})
        break

soup = BeautifulSoup(open(HTML, encoding="utf-8").read(), "lxml")
canon = soup.find("link", rel="canonical")
print("\ncanonical:", canon.get("href") if canon else None)
og = soup.find("meta", property="og:url")
print("og:url   :", og.get("content") if og else None)

cards = soup.select(".dl-card.dl-card-variant-default")
print(f"\n--- availability container state per card (n={len(cards)}) ---")
empty_idx = []
for i, c in enumerate(cards):
    cont = c.select_one('[data-test-id="availabilities-container"]')
    if cont is None:
        state, kids = "MISSING", "-"
    else:
        kids = len(cont.find_all(recursive=False))
        state = "UNHYDRATED" if kids == 0 else "loaded"
        if kids == 0:
            empty_idx.append(i)
    print(f"  [{i:02d}] {state:<12} children={kids}")

print("\nunhydrated card indexes:", empty_idx)
print("\nraw HTML of card 12's container:")
print(cards[12].select_one('[data-test-id="availabilities-container"]'))
