"""Refresh data/visitors.json from GoatCounter.

Writes totals by country, state or province, and city: no pages, referrers,
times, browsers or addresses ever leave the private dashboard.

GoatCounter names the country and, for most visits, the state. js/site.js also
asks Free IP API for an estimate of the visitor's place and records it in
GoatCounter as an event named place/COUNTRY/STATE/CITY. GoatCounter locates that
event exactly as it located the visit, so the events of the visits it could not
place in a state can be told apart, and only those take the estimated state.

Environment:
  GOATCOUNTER_SITE   the site code, as in https://CODE.goatcounter.com
  GOATCOUNTER_TOKEN  an API token with the "read statistics" permission
"""
import datetime
import http.client
import json
import os
import re
import ssl
import sys
import time
import unicodedata
import urllib.parse

SITE = os.environ.get("GOATCOUNTER_SITE", "").strip()
TOKEN = os.environ.get("GOATCOUNTER_TOKEN", "").strip()
SINCE = "2026-12-01"
DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "data")
OUT = os.path.join(DATA, "visitors.json")
PAUSE = 0.35  # GoatCounter allows four requests a second.
CONNECT_ATTEMPTS = 35
CONNECT_BUDGET_SECONDS = 90.0
HTTP_ATTEMPTS = 5
RETRYABLE_STATUSES = (404, 429, 500, 502, 503, 504)

_connection = None
_ssl_context = ssl.create_default_context()


def _close_connection():
    global _connection
    if _connection is not None:
        try:
            _connection.close()
        except OSError:
            pass
        _connection = None


def _request(target, headers):
    """Send one GET request over a reused HTTPS connection."""
    global _connection
    if _connection is None:
        _connection = http.client.HTTPSConnection(
            f"{SITE}.goatcounter.com", timeout=30, context=_ssl_context
        )
    try:
        _connection.request("GET", target, headers=headers)
        response = _connection.getresponse()
        body = response.read()
        status = response.status
        retry_after = response.getheader("Retry-After") or response.getheader("X-Rate-Limit-Reset")
        if response.will_close or (response.getheader("Connection") or "").lower() == "close":
            _close_connection()
        return status, body, retry_after
    except Exception:
        _close_connection()
        raise


def _retry_delay(retry_after, default_delay):
    if retry_after:
        try:
            return max(default_delay, min(float(retry_after), 30.0))
        except ValueError:
            pass
    return default_delay


def get(path, **params):
    query = urllib.parse.urlencode(params)
    target = f"/api/v0/{path}?{query}" if query else f"/api/v0/{path}"
    headers = {
        "Authorization": f"Bearer {TOKEN}",
        "Content-Type": "application/json",
        "User-Agent": "visitor-map-updater",
        "Connection": "keep-alive",
    }
    # GoatCounter's edge sometimes resets new TLS handshakes before replying,
    # while an established keep-alive connection handles later requests cleanly.
    # GoatCounter has also answered 404 "not found" to the first request made
    # after the token went unused for a day, and 200 moments later.
    deadline = time.monotonic() + CONNECT_BUDGET_SECONDS
    connect_errors = 0
    http_errors = 0
    while True:
        try:
            status, body, retry_after = _request(target, headers)
        except (OSError, http.client.HTTPException) as error:
            connect_errors += 1
            if connect_errors < CONNECT_ATTEMPTS and time.monotonic() < deadline:
                delay = min(0.5 + 0.25 * (connect_errors - 1), 2.0)
                time.sleep(min(delay, max(0.0, deadline - time.monotonic())))
                continue
            sys.exit(f"Could not reach GoatCounter for {path} after {connect_errors} attempts: {error}")

        if 200 <= status < 300:
            try:
                return json.loads(body)
            except ValueError as error:
                http_errors += 1
                if http_errors < HTTP_ATTEMPTS:
                    time.sleep(2 + (http_errors - 1) * 3)
                    continue
                sys.exit(f"GoatCounter returned invalid JSON for {path}: {error}")

        if status in RETRYABLE_STATUSES and http_errors < HTTP_ATTEMPTS - 1:
            delay = 2 + http_errors * 3
            if status == 429:
                delay = _retry_delay(retry_after, delay)
            http_errors += 1
            time.sleep(delay)
            continue

        detail = body.decode("utf-8", "replace")[:300]
        sys.exit(f"GoatCounter answered {status} for {path}: {detail}")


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
            headers = {
                "Authorization": f"Bearer {TOKEN}",
                "User-Agent": "visitor-map-updater",
                "Connection": "keep-alive",
            }
            if with_type:
                headers["Content-Type"] = "application/json"
            status, note = "ERR", ""
            for attempt in range(CONNECT_ATTEMPTS):
                try:
                    status, body, _ = _request(f"/api/v0/{path}", headers)
                    if 200 <= status < 300:
                        data = json.loads(body)
                        rows_data = data.get("stats")
                        note = f"ok, {len(rows_data)} rows" if isinstance(rows_data, list) else "ok"
                    else:
                        try:
                            note = str(json.loads(body).get("error"))[:120]
                        except ValueError:
                            note = "unreadable error"
                    break
                except (OSError, http.client.HTTPException) as error:
                    note = str(error)[:120]
                    if attempt < CONNECT_ATTEMPTS - 1:
                        time.sleep(min(0.5 + 0.25 * attempt, 2.0))
            print(f"{status}  content-type={'yes' if with_type else 'no '}  {path.split('?')[0]}{' +window' if '?' in path else ''}{' +limit' if 'limit=' in path else ''}  {note}")
            time.sleep(0.6)


def rows(path, **params):
    """All rows of a statistic that comes in pages, leaving out empty ones."""
    found, offset = [], 0
    while True:
        time.sleep(PAUSE)
        page = get(path, limit=100, offset=offset, **params)
        batch = page.get("stats") or []
        for row in batch:
            name, count = (row.get("name") or "").strip(), int(row.get("count") or 0)
            if count > 0:
                found.append(((row.get("id") or "").upper(), "" if name == "(unknown)" else name, count))
        if not page.get("more") or not batch:
            return found
        offset += len(batch)


def is_name(text):
    """Whether a text can be a place name. Anyone can send an event to
    GoatCounter, so nothing else may reach the page."""
    return 0 < len(text) <= 60 and all(c.isalpha() or unicodedata.combining(c) or c in " .,'’()-" for c in text)


def paths():
    """The ids of the site's pages, and the estimated places."""
    pages, places, after = [], [], 0
    while True:
        time.sleep(PAUSE)
        body = get("paths", limit=100, after=after)
        batch = body.get("paths") or []
        for item in batch:
            if not item.get("event"):
                pages.append(item["id"])
                continue
            parts = (item.get("path") or "").split("/")
            if len(parts) not in (3, 4) or parts[0] != "place":
                continue
            code, region, city = (parts[1:] + [""])[:3]
            if re.fullmatch("[A-Z]{2}", code) and is_name(region) and (not city or is_name(city)):
                title = (item.get("title") or "").strip()
                places.append({"id": item["id"], "code": code, "region": region, "city": city,
                               "country": title if is_name(title) else code})
        if not body.get("more") or not batch:
            return pages, places
        after = batch[-1]["id"]


def fold(name):
    """A name the way data/world.json keys it. js/site.js does the same."""
    plain = "".join(c for c in unicodedata.normalize("NFD", name) if not unicodedata.combining(c))
    return re.sub("[^a-z0-9]+", " ", plain.lower()).strip()


def totals(window, location_window, positions):
    """The number of visits, and their countries with states and cities."""
    pages, places = paths()
    if not pages:
        return 0, []
    # Events are not visits, so every total counts the pages only.
    visits = {"include_paths": ",".join(str(number) for number in pages)}
    total = int(get("stats/total", **window, **visits).get("total") or 0)

    countries = {}
    for code, name, count in rows("stats/locations", **location_window, **visits):
        if len(code) == 2 and code.isalpha():
            countries[code] = {"code": code, "name": name or code, "count": count, "regions": {}}
    for code, entry in countries.items():
        for _, name, count in rows(f"stats/locations/{code}", **location_window, **visits):
            if name:
                entry["regions"][name] = {"count": count, "cities": {}}

    def region_of(entry, name):
        """The country's own spelling of a state, if it already has that state."""
        known = positions.get(entry["code"], {})
        for other in entry["regions"]:
            if fold(other) == fold(name) or (fold(name) in known and known[fold(name)] == known.get(fold(other))):
                return other
        return None

    def add_city(region, city, count):
        count = min(count, region["count"] - sum(region["cities"].values()))
        if city and count > 0:
            region["cities"][city] = region["cities"].get(city, 0) + count

    def add_estimate(entry, place, count):
        """Give visits without a state the estimated one."""
        count = min(count, entry["count"] - sum(r["count"] for r in entry["regions"].values()))
        if count > 0:
            name = region_of(entry, place["region"]) or place["region"]
            region = entry["regions"].setdefault(name, {"count": 0, "cities": {}})
            region["count"] += count
            add_city(region, place["city"], count)

    for place in places:
        event = {"include_paths": place["id"]}
        entry = countries.get(place["code"])
        if entry:
            for _, name, count in rows(f"stats/locations/{place['code']}", **location_window, **event):
                if not name:
                    add_estimate(entry, place, count)
                elif name in entry["regions"] and region_of(entry, place["region"]) == name:
                    add_city(entry["regions"][name], place["city"], count)
                # Otherwise the two sources name different states. The visit
                # keeps GoatCounter's state and gets no city.
        # Visits that GoatCounter could not place in any country.
        lost = total - sum(c["count"] for c in countries.values())
        if lost > 0:
            for code, name, count in rows("stats/locations", **location_window, **event):
                if not name and not re.fullmatch("[A-Z]{2}", code):
                    count = min(count, lost)
                    entry = countries.setdefault(place["code"], {
                        "code": place["code"], "name": place["country"], "count": 0, "regions": {}})
                    entry["count"] += count
                    add_estimate(entry, place, count)

    def ranked(items):
        return sorted(items, key=lambda item: (-item["count"], item["name"]))

    for entry in countries.values():
        regions = []
        for name, region in entry.pop("regions").items():
            item = {"name": name, "count": region["count"]}
            if region["cities"]:
                item["cities"] = ranked([{"name": c, "count": n} for c, n in region["cities"].items()])
            regions.append(item)
        if regions:
            entry["regions"] = ranked(regions)
    return total, ranked(countries.values())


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

    with open(os.path.join(DATA, "world.json")) as handle:
        positions = json.load(handle).get("regions", {})
    total, ranked = totals(window, location_window, positions)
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
    regions = [region for country in ranked for region in country.get("regions", [])]
    cities = sum(len(region.get("cities", [])) for region in regions)
    print(f"Wrote {total} visits from {len(ranked)} countries, {len(regions)} states or provinces and {cities} cities.")


if __name__ == "__main__":
    try:
        main()
    finally:
        _close_connection()
