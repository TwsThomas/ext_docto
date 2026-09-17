"""Dump the real card + availability structure from the saved Doctolib page."""
from bs4 import BeautifulSoup

PATH = (
    "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/"
    "Masseur-kinésithérapeute ostéopathe à 75011.html"
)
html = open(PATH, encoding="utf-8").read()
soup = BeautifulSoup(html, "lxml")

cards = soup.select(".dl-card.dl-card-variant-default")
print("cards (.dl-card-variant-default):", len(cards))
print("cards (.dl-card):", len(soup.select(".dl-card")))

for i, c in enumerate(cards):
    h2 = c.select_one("h2")
    name = h2.get_text(" ", strip=True) if h2 else "<no h2>"
    cont = c.select_one('[data-test-id="availabilities-container"]')
    txt = cont.get_text(" ", strip=True) if cont else "<none>"
    print(f"  [{i:02d}] {name[:52]:<52} | avail={txt[:70]}")

print("\n\n" + "=" * 90)
print("FULL AVAILABILITY BLOCK — card 0")
print("=" * 90)
c0 = cards[0]
cont = c0.select_one('[data-test-id="availabilities-container"]')
print(cont.prettify()[:6000] if cont else "none")

print("\n\n" + "=" * 90)
print("FULL AVAILABILITY BLOCK — card 1")
print("=" * 90)
c1 = cards[1]
cont1 = c1.select_one('[data-test-id="availabilities-container"]')
print(cont1.prettify()[:6000] if cont1 else "none")
