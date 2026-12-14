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

/* Visitor map. It shows totals by country, and by state or province where the
   analytics record one, read from /data/visitors.json, which a scheduled job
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

  /* Turn the totals into places. A state or province is its own place, on
     the map where its position is known and in the list either way. What is
     left of a country's count stays with the country, and says so when other
     visits from that country do have a state. */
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
        if (!at) unplaced += count;
        places.push({ label: `${region.name}, ${country.name}`, count, at: at || null });
      });
      const kind = country.code === "US" ? "state" : "region";
      const label = rest < country.count ? `${country.name}, ${kind} not recorded` : country.name;
      if (rest > 0) places.push({ label, count: rest, at: centre });
      // States with no known position are still drawn, at the country's centre.
      if (unplaced > 0) places.push({ label: country.name, count: unplaced, at: centre, mapOnly: true });
    });
    return places.sort((a, b) => b.count - a.count);
  };

  const render = (world, data) => {
    const countries = (data.countries || [])
      .filter((c) => c && c.count > 0 && world.centroids[c.code])
      .sort((a, b) => b.count - a.count);
    const places = placesOf(world, countries);
    const located = countries.reduce((sum, c) => sum + c.count, 0);
    const total = Math.max(data.total || 0, located);
    if (total > located) places.push({ label: "Location not recorded", count: total - located, at: null });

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
    places.filter((place) => !place.mapOnly).slice(0, 6).forEach((place) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      const count = document.createElement("span");
      name.textContent = place.label;
      count.textContent = place.count.toLocaleString("en-US");
      item.append(name, count);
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
