#!/usr/bin/env python3
"""Prints what Apple says about the newest builds (read only). Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, BUNDLE_ID, optional BUILD to wait for."""
import base64, json, os, subprocess, time, urllib.error, urllib.parse, urllib.request
E = os.environ
b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def jwt():
    now = int(time.time())
    msg = b64(json.dumps({"alg": "ES256", "kid": E["ASC_KEY_ID"], "typ": "JWT"}).encode()) + "." + b64(json.dumps({"iss": E["ASC_ISSUER_ID"], "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"}).encode())
    s = subprocess.run(["openssl", "dgst", "-sha256", "-sign", E["ASC_KEY_PATH"]], input=msg.encode(), capture_output=True, check=True).stdout
    i, out = 2, b""
    for _ in range(2):
        n = s[i + 1]; out += s[i + 2:i + 2 + n].lstrip(b"\0").rjust(32, b"\0"); i += 2 + n
    return msg + "." + b64(out)


def get(path, **q):
    r = urllib.request.Request("https://api.appstoreconnect.apple.com/v1/" + path + "?" + urllib.parse.urlencode(q), headers={"Authorization": "Bearer " + jwt()})
    try:
        return json.load(urllib.request.urlopen(r, timeout=60))
    except urllib.error.HTTPError as e:
        print("  Apple answered", e.code, e.read().decode("utf-8", "replace")[:500]); return {"data": []}


app = get("apps", **{"filter[bundleId]": E["BUNDLE_ID"]})["data"][0]["id"]
want = E.get("BUILD")
for turn in range(40):
    r = get("builds", **{"filter[app]": app, "sort": "-uploadedDate", "limit": 8, "include": "buildBetaDetail"})
    beta = {x["id"]: x["attributes"] for x in r.get("included", [])}
    rows = {b["attributes"]["version"]: (b["attributes"]["processingState"], beta.get(b["relationships"]["buildBetaDetail"]["data"]["id"], {}) if b["relationships"]["buildBetaDetail"].get("data") else {}) for b in r["data"]}
    if not want or rows.get(want, ("PROCESSING",))[0] != "PROCESSING":
        break
    time.sleep(20)
for v, (state, d) in rows.items():
    print(f"build {v}: {state}, internal {d.get('internalBuildState')}, external {d.get('externalBuildState')}")
for u in get(f"apps/{app}/buildUploads", **{"limit": 8, "sort": "-uploadedDate"})["data"]:
    a = u["attributes"]; print("upload", a.get("cfBundleVersion"), json.dumps(a.get("state")))
for g in get(f"apps/{app}/betaGroups", limit=20)["data"]:
    a = g["attributes"]; print("group", a.get("name"), "| internal:", a.get("isInternalGroup"), "| gets every build:", a.get("hasAccessToAllBuilds"))
