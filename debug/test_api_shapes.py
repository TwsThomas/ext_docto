"""Which hcp/search request shapes are accepted? Decides the extension architecture."""
import json
import urllib.request
import urllib.error

HAR = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
d = json.load(open(HAR, encoding="utf-8"))
entry = next(e for e in d["log"]["entries"] if "hcp/search" in e["request"]["url"])

SKIP = {"accept-encoding", "content-length", "host", "connection"}
base_headers = {
    h["name"]: h["value"]
    for h in entry["request"]["headers"]
    if h["name"].lower() not in SKIP and not h["name"].startswith(":")
}
har_body = json.loads(entry["request"]["postData"]["text"])
place = har_body["location"]["place"]
print("HAR body keys:", list(har_body.keys()), "| location keys:", list(har_body["location"].keys()))
print("place keys:", list(place.keys()))

URL = "https://www.doctolib.fr/patient-health-search/api/v1/hcp/search?page=0"


def call(label, body, headers):
    req = urllib.request.Request(URL, data=json.dumps(body).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=45) as r:
            j = json.loads(r.read().decode())
        provs = j.get("healthcareProviders", [])
        names = [f"{p.get('firstName','')} {p.get('name','')}".strip() for p in provs]
        print(f"  {label:<46} -> HTTP {r.status} total={j.get('total')} n={len(provs)}")
        print(f"      first: {names[:2]}")
    except urllib.error.HTTPError as ex:
        print(f"  {label:<46} -> HTTP {ex.code} {ex.read()[:120]}")
    except Exception as ex:
        print(f"  {label:<46} -> FAIL {type(ex).__name__}: {ex}")


print("\n=== A: full HAR body, NO csrf header (is the token required?) ===")
h = {k: v for k, v in base_headers.items() if k.lower() != "x-csrf-token"}
call("full body, no csrf", har_body, h)

print("\n=== B: minimal place object, WITH csrf ===")
minimal_place = {k: place[k] for k in ("id", "placeId", "name", "type", "country", "zipcodes") if k in place}
call("minimal place", {"keyword": har_body["keyword"], "location": {"place": minimal_place}, "filters": {}}, base_headers)

print("\n=== C: place as slug only, WITH csrf ===")
call("slug only", {"keyword": har_body["keyword"], "location": {"place": {"slug": "75011-paris"}}, "filters": {}}, base_headers)

print("\n=== D: no location at all, WITH csrf ===")
call("no location", {"keyword": har_body["keyword"], "filters": {}}, base_headers)
