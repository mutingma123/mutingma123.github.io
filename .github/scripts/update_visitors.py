"""Refresh data/visitors.json from GoatCounter.

Writes totals by country, and by state or province where GoatCounter records
one: no pages, referrers, times, browsers or anything about a single visit
ever leaves the private dashboard.

Environment:
  GOATCOUNTER_SITE   the site code, as in https://CODE.goatcounter.com
  GOATCOUNTER_TOKEN  an API token with the "read statistics" permission
"""
import datetime
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

SITE = os.environ.get("GOATCOUNTER_SITE", "").strip()
TOKEN = os.environ.get("GOATCOUNTER_TOKEN", "").strip()
SINCE = "2026-12-01"
OUT = os.path.join(os.path.dirname(__file__), "..", "..", "data", "visitors.json")


def get(path, **params):
    url = f"https://{SITE}.goatcounter.com/api/v0/{path}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {TOKEN}",
        "Content-Type": "application/json",
        "User-Agent": "visitor-map-updater",
    })
    # GoatCounter has twice answered 404 "not found" to the first request made
    # after the token had gone unused for a day, and 200 to the same request
    # moments later. So a 404 is retried, like a rate limit or a server error.
    attempts = 5
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code in (404, 429, 500, 502, 503, 504) and attempt < attempts - 1:
                time.sleep(2 + attempt * 3)
                continue
            detail = error.read().decode("utf-8", "replace")[:300]
            sys.exit(f"GoatCounter answered {error.code} for {path}: {detail}")
        except (urllib.error.URLError, TimeoutError) as error:
            if attempt < attempts - 1:
                time.sleep(2 + attempt * 3)
                continue
            sys.exit(f"Could not reach GoatCounter for {path}: {error}")


def diagnose():
    """Print only the status of a few requests. Response bodies are never
    printed, because the run log of a public repository is public."""
    now = datetime.datetime.now(datetime.timezone.utc)
    end = now.replace(minute=0, second=0, microsecond=0).strftime("%Y-%m-%dT%H:00:00Z")
    window = urllib.parse.urlencode({"start": f"{SINCE}T00:00:00Z", "end": end})
    print(f"site code length {len(SITE)}, token length {len(TOKEN)}")
    for path in ("me", "stats/total", "stats/locations", f"stats/total?{window}",
                 f"stats/locations?{window}", f"stats/locations?limit=100&offset=0&{window}",
                 f"stats/locations/US?{window}", "stats/browsers", "paths"):
        for with_type in (True, False):
            headers = {"Authorization": f"Bearer {TOKEN}", "User-Agent": "visitor-map-updater"}
            if with_type:
                headers["Content-Type"] = "application/json"
            request = urllib.request.Request(f"https://{SITE}.goatcounter.com/api/v0/{path}", headers=headers)
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    body = json.load(response)
                    rows = body.get("stats")
                    note = f"ok, {len(rows)} rows" if isinstance(rows, list) else "ok"
                    status = response.status
            except urllib.error.HTTPError as error:
                status = error.code
                try:
                    note = str(json.loads(error.read().decode("utf-8", "replace")).get("error"))[:120]
                except ValueError:
                    note = "unreadable error"
            print(f"{status}  content-type={'yes' if with_type else 'no '}  {path.split('?')[0]}{' +window' if '?' in path else ''}{' +limit' if 'limit=' in path else ''}  {note}")
            time.sleep(0.6)


def main():
    if os.environ.get("DIAGNOSE") == "true":
        return diagnose()
    if not SITE or not TOKEN:
        print("::warning::GOATCOUNTER_TOKEN is not set, so the visitor map was not refreshed.")
        return

    now = datetime.datetime.now(datetime.timezone.utc)
    window = {
        "start": f"{SINCE}T00:00:00Z",
        "end": now.replace(minute=0, second=0, microsecond=0).strftime("%Y-%m-%dT%H:00:00Z"),
    }
    # GoatCounter files locations under UTC days, but turns the end of the range
    # into a day in the account's own timezone. From 6 p.m. to midnight Central,
    # that leaves out the current UTC day, so that evening's visits reached the
    # total and not the map. Ending a day later always covers the current day.
    location_window = {**window, "end": (now + datetime.timedelta(days=1)).strftime("%Y-%m-%dT%H:00:00Z")}

    countries = {}
    offset = 0
    while True:
        page = get("stats/locations", limit=100, offset=offset, **location_window)
        rows = page.get("stats") or []
        for row in rows:
            code = (row.get("id") or "").upper()
            count = int(row.get("count") or 0)
            if len(code) == 2 and code.isalpha() and count > 0:
                entry = countries.setdefault(code, {"code": code, "name": row.get("name") or code, "count": 0})
                entry["count"] += count
        if not page.get("more") or not rows:
            break
        offset += len(rows)
        time.sleep(0.5)

    # States and provinces inside each country. GoatCounter gives these by name
    # only, and only for the countries its "collect regions" setting covers.
    for code, entry in countries.items():
        regions = {}
        offset = 0
        while True:
            time.sleep(0.4)
            page = get(f"stats/locations/{code}", limit=100, offset=offset, **location_window)
            rows = page.get("stats") or []
            for row in rows:
                name = (row.get("name") or "").strip()
                count = int(row.get("count") or 0)
                if name and name != "(unknown)" and count > 0:
                    regions[name] = regions.get(name, 0) + count
            if not page.get("more") or not rows:
                break
            offset += len(rows)
        if regions:
            entry["regions"] = [
                {"name": name, "count": count}
                for name, count in sorted(regions.items(), key=lambda item: (-item[1], item[0]))
            ]

    time.sleep(0.5)
    total = int(get("stats/total", **window).get("total") or 0)

    ranked = sorted(countries.values(), key=lambda c: (-c["count"], c["name"]))
    new = {"since": SINCE, "total": total, "countries": ranked}

    try:
        with open(OUT) as handle:
            old = json.load(handle)
    except (OSError, ValueError):
        old = {}
    if {key: old.get(key) for key in new} == new:
        print("No change in the totals.")
        return

    new = {"updated": now.strftime("%Y-%m-%dT%H:%M:%SZ"), **new}
    with open(OUT, "w") as handle:
        json.dump(new, handle, indent=2, ensure_ascii=False)
        handle.write("\n")
    places = sum(len(c.get("regions", [])) for c in ranked)
    print(f"Wrote {total} visits from {len(ranked)} countries and {places} states or provinces.")


if __name__ == "__main__":
    main()
