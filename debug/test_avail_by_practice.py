"""THE decisive test: does availabilities.json work with practice_ids ALONE?

If yes, the extension can get exact dates straight from the practice id embedded
in each card's href (`?pid=practice-371486`) - no place object, no csrf, no MAIN world.
"""
import json
import urllib.request
import urllib.error
from datetime import datetime, timezone, timedelta
from urllib.parse import urlencode

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")

# practice ids pulled straight out of the saved page's card hrefs
CASES = [
    ("371486", "Maxime DE LABEAU       (DOM shows: jeu. 17 Apres-midi)"),
    ("820556", "Karim BENALIKHOUDJA    (DOM shows: a partir du ven. 16 oct 2026)"),
    ("727910", "Cedric Geneste         (DOM shows: a partir du mar. 22 sept 2026)"),
    ("775497", "Bastien Lutfalla       (DOM shows: Aucune dispo en ligne)"),
    ("86045",  "JEAN-MARC GARDIL       (DOM unhydrated)"),
]

now = datetime.now().astimezone().replace(microsecond=0).isoformat()


def get(label, params):
    url = "https://www.doctolib.fr/search/availabilities.json?" + urlencode(params)
    req = urllib.request.Request(url, headers={
        "user-agent": UA, "accept": "application/json, text/plain, */*",
        "referer": "https://www.doctolib.fr/",
    })
    print(f"\n{label}")
    print(f"  URL: {url}")
    try:
        with urllib.request.urlopen(req, timeout=45) as r:
            j = json.loads(r.read().decode())
        dates = [(a.get("date"), len(a.get("slots") or [])) for a in j.get("availabilities", [])]
        print(f"  HTTP {r.status} | total={j.get('total')} next_slot={j.get('next_slot')} reason={j.get('reason')}")
        print(f"  availabilities (date, n_slots): {dates}")
    except urllib.error.HTTPError as ex:
        print(f"  HTTP {ex.code}: {ex.read()[:200]}")
    except Exception as ex:
        print(f"  FAIL {type(ex).__name__}: {ex}")


for pid, desc in CASES:
    get(f"{desc}\n  -> practice_ids={pid} ONLY", {
        "telehealth": "false", "limit": "3",
        "start_date_time": now, "practice_ids": pid,
    })

print("\n\n=== control: with agenda_ids + visit_motive_id (the full param set) ===")
get("Maxime DE LABEAU, full param set", {
    "telehealth": "false", "limit": "3", "start_date_time": now,
    "visit_motive_id": "1428420", "agenda_ids": "224215", "practice_ids": "371486",
})
