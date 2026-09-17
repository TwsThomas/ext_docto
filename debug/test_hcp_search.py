"""Replay the hcp/search API from the HAR: does it need auth? Does ?page=N paginate?"""
import json
import urllib.request
import urllib.error

HAR = "/Users/t.schmitt/Documents/Python/ext_docto/data/Docto_nav/www.doctolib.fr.har"
d = json.load(open(HAR, encoding="utf-8"))

entry = None
for e in d["log"]["entries"]:
    if "hcp/search" in e["request"]["url"]:
        entry = e
        break
assert entry, "no hcp/search in HAR"

SKIP = {":authority", "accept-encoding", "content-length", "host", "connection"}
headers = {
    h["name"]: h["value"]
    for h in entry["request"]["headers"]
    if h["name"].lower() not in SKIP and not h["name"].startswith(":")
}
body = entry["request"]["postData"]["text"]
print("replaying body of length", len(body))
print("headers sent:", sorted(k for k in headers if not k.startswith(":")))

for page in (0, 1, 2):
    url = f"https://www.doctolib.fr/patient-health-search/api/v1/hcp/search?page={page}"
    req = urllib.request.Request(url, data=body.encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=45) as r:
            j = json.loads(r.read().decode("utf-8"))
        provs = j.get("healthcareProviders", [])
        names = [f"{p.get('firstName','')} {p.get('name','')}".strip() for p in provs]
        print(f"\npage={page}  HTTP {r.status}  total={j.get('total')}  returned={len(provs)}")
        print("  first 3:", names[:3])
        print("  last  3:", names[-3:])
    except urllib.error.HTTPError as ex:
        print(f"\npage={page}  HTTPError {ex.code}: {ex.read()[:200]}")
    except Exception as ex:
        print(f"\npage={page}  FAILED: {type(ex).__name__}: {ex}")
