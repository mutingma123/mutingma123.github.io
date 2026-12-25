/* Small page behaviours. */

/* Looping previews stay still for visitors who prefer reduced motion,
   and play only while they are on screen. */
(() => {
  const videos = document.querySelectorAll("video[data-autoplay]");
  if (!videos.length) return;

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    videos.forEach((video) => {
      video.removeAttribute("autoplay");
      video.pause();
      video.controls = true;
    });
    return;
  }

  if (!("IntersectionObserver" in window)) return;
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) entry.target.play().catch(() => {});
      else entry.target.pause();
    });
  }, { threshold: 0.2 });
  videos.forEach((video) => observer.observe(video));
})();

/* Estimated place of a visit. The analytics can tell the country of a visit and
   usually the state, never the city. So the browser asks Free IP API for the
   place its network address suggests, and records the names of the country, the
   state and the city as one analytics event. Nothing is stored in the browser.
   Whoever blocks the analytics, or sends the Global Privacy Control signal, is
   not looked up. */
(() => {
  const clean = (name) => {
    const text = String(name || "").replace(/[/\s]+/g, " ").trim();
    return /^(-|unknown|n\/?a|not available)$/i.test(text) ? "" : text;
  };

  const record = () => {
    const counter = window.goatcounter;
    if (!counter || !counter.count || !counter.filter || counter.filter()) return;
    if (navigator.globalPrivacyControl || navigator.webdriver) return;
    fetch("https://free.freeipapi.com/api/v1/json", { credentials: "omit", referrerPolicy: "no-referrer" })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(response.status))))
      .then((place) => {
        const code = clean(place.countryCode).toUpperCase();
        const city = clean(place.cityName);
        // City states such as Singapore can come without a state.
        const region = clean(place.regionName) || city;
        if (!/^[A-Z]{2}$/.test(code) || !region) return;
        counter.count({
          path: ["place", code, region, city].join("/"),
          title: clean(place.countryName) || code,
          referrer: "",
          event: true,
        });
      })
      .catch(() => {}); // Without an answer, the visit keeps the analytics' own location.
  };

  // Like the visit itself, this waits until the page is really on screen.
  const whenVisible = () => {
    if (document.visibilityState === "visible") {
      record();
      return;
    }
    document.addEventListener("visibilitychange", function wait() {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", wait);
      record();
    });
  };

  // The analytics script has loaded, or has been blocked, by the load event.
  if (document.readyState === "complete") whenVisible();
  else window.addEventListener("load", whenVisible);
})();

/* Visitor map. It shows totals by country, state or province, and city, as far
   as they are known, read from /data/visitors.json, which a scheduled job
   refreshes from the site's private analytics. /data/world.json holds the land
   outline and the positions of countries, states and provinces, already
   projected (Equal Earth), so nothing here needs map mathematics. The land
   outline and the states and provinces are from Natural Earth (public
   domain); the country positions are from the mledoze/countries dataset
   (ODbL). */
(() => {
  const root = document.querySelector("[data-visitors]");
  if (!root) return;

  const SVG = "http://www.w3.org/2000/svg";
  const mapBox = root.querySelector("[data-visitor-map]");
  const summary = root.querySelector("[data-visitor-summary]");
  const topList = root.querySelector("[data-visitor-top]");
  const updated = root.querySelector("[data-visitor-updated]");

  const svgEl = (name, attrs) => {
    const el = document.createElementNS(SVG, name);
    Object.entries(attrs || {}).forEach(([key, value]) => el.setAttribute(key, value));
    return el;
  };

  const plural = (n, word, words) => `${n.toLocaleString("en-US")} ${n === 1 ? word : words}`;

  const monthYear = (iso) => {
    const date = new Date(`${iso}T12:00:00Z`);
    return date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  };

  // Fold a state or province name the way /data/world.json keys them.
  const fold = (name) => name.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  // What to call the visits of a country that came without a state.
  const noRegion = (country) => `${country.code === "US" ? "state" : "region"} not recorded`;

  /* Turn the totals into dots for the map. A state or province has its own
     dot where its position is known. What is left of a country's count stays
     at the country's centre, and says so when other visits from that country
     do have a state. */
  const placesOf = (world, countries) => {
    const places = [];
    countries.forEach((country) => {
      const known = (world.regions || {})[country.code] || {};
      const centre = world.centroids[country.code];
      let rest = country.count;
      let unplaced = 0;
      (country.regions || []).forEach((region) => {
        if (!region || !region.name || !(region.count > 0)) return;
        const count = Math.min(region.count, rest);
        if (!count) return;
        rest -= count;
        const at = known[fold(region.name)];
        if (at) places.push({ label: `${region.name}, ${country.name}`, count, at });
        else unplaced += count;
      });
      const label = rest < country.count ? `${country.name}, ${noRegion(country)}` : country.name;
      if (rest > 0) places.push({ label, count: rest, at: centre });
      // States with no known position are still drawn, at the country's centre.
      if (unplaced > 0) places.push({ label: country.name, count: unplaced, at: centre });
    });
    return places.sort((a, b) => b.count - a.count);
  };

  /* Rows for the list. Every country is named, however few its visits: the
     first ones get a row each, with their states or provinces underneath and
     the known cities in brackets, and any others share the last row. */
  const COUNTRY_ROWS = 6;
  const rowsOf = (countries, unlocated) => {
    const tally = (items) => items.map((item) => {
      const cities = item.cities && item.cities.length ? ` (${tally(item.cities)})` : "";
      return `${item.name}\u00a0${item.count.toLocaleString("en-US")}${cities}`;
    }).join(", ");
    const sum = (items) => items.reduce((all, item) => all + item.count, 0);
    const rows = countries.slice(0, COUNTRY_ROWS).map((country) => {
      const regions = (country.regions || []).filter((region) => region && region.name && region.count > 0);
      const rest = country.count - sum(regions);
      if (regions.length && rest > 0) regions.push({ name: noRegion(country), count: rest });
      return { label: country.name, count: country.count, detail: tally(regions) };
    });
    const others = countries.slice(COUNTRY_ROWS);
    if (others.length) rows.push({ label: "Other countries", count: sum(others), detail: tally(others.map(({ name, count }) => ({ name, count }))) });
    if (unlocated > 0) rows.push({ label: "Location not recorded", count: unlocated, detail: "" });
    return rows;
  };

  const render = (world, data) => {
    const countries = (data.countries || [])
      .filter((c) => c && c.count > 0)
      .sort((a, b) => b.count - a.count);
    const places = placesOf(world, countries);
    const located = countries.reduce((sum, c) => sum + c.count, 0);
    const total = Math.max(data.total || 0, located);

    const svg = svgEl("svg", {
      viewBox: `0 0 ${world.width} ${world.height}`,
      role: "img",
      "aria-label": "World map of visitors by country and state",
    });
    svg.appendChild(svgEl("path", { class: "vm-land", d: world.land }));

    // Largest first, so small places stay on top and can be pointed at.
    places.filter((place) => place.at).forEach((place) => {
      const [x, y] = place.at;
      const radius = Math.min(26, 5 + 3 * Math.sqrt(place.count));
      const group = svgEl("g", { class: "vm-dot" });
      const title = svgEl("title");
      title.textContent = `${place.label}: ${plural(place.count, "visit", "visits")}`;
      group.appendChild(title);
      group.appendChild(svgEl("circle", { class: "vm-halo", cx: x, cy: y, r: radius }));
      group.appendChild(svgEl("circle", { class: "vm-core", cx: x, cy: y, r: 2.6 }));
      svg.appendChild(group);
    });

    mapBox.replaceChildren(svg);

    const since = data.since ? monthYear(data.since) : "";
    if (!total) {
      summary.textContent = `Counting began in ${since || "December 2026"}. The map fills in as visits arrive.`;
      return;
    }

    summary.textContent =
      `${plural(total, "visit", "visits")} from ${plural(countries.length, "country", "countries")}` +
      (since ? ` since ${since}.` : ".");

    topList.replaceChildren();
    rowsOf(countries, total - located).forEach((row) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      const count = document.createElement("span");
      name.textContent = row.label;
      count.className = "visitor-count";
      count.textContent = row.count.toLocaleString("en-US");
      item.append(name, count);
      if (row.detail) {
        const detail = document.createElement("span");
        detail.className = "visitor-detail";
        detail.textContent = row.detail;
        item.append(detail);
      }
      topList.appendChild(item);
    });

    if (data.updated && updated) {
      const day = new Date(data.updated);
      if (!Number.isNaN(day.getTime())) {
        updated.textContent = ` Last change: ${day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.`;
      }
    }
  };

  let started = false;
  const load = () => {
    if (started) return;
    started = true;
    Promise.all([
      fetch("/data/world.json").then((r) => r.json()),
      fetch("/data/visitors.json", { cache: "no-cache" }).then((r) => r.json()),
    ])
      .then(([world, data]) => render(world, data))
      .catch(() => {
        root.hidden = true;
      });
  };

  // The map data is fetched only when the footer is about to come into view.
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        load();
      }
    }, { rootMargin: "600px" });
    observer.observe(root);
  } else {
    load();
  }
})();
