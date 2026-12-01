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

/* Visitor map. It shows country totals only, read from /data/visitors.json,
   which a scheduled job refreshes from the site's private analytics.
   /data/world.json holds the land outline and country positions, already
   projected (Equal Earth), so nothing here needs map mathematics. The land
   outline is from Natural Earth (public domain) and the country positions
   are from the mledoze/countries dataset (ODbL). */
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

  const render = (world, data) => {
    const countries = (data.countries || [])
      .filter((c) => c && c.count > 0 && world.centroids[c.code])
      .sort((a, b) => b.count - a.count);

    const svg = svgEl("svg", {
      viewBox: `0 0 ${world.width} ${world.height}`,
      role: "img",
      "aria-label": "World map of visitors by country",
    });
    svg.appendChild(svgEl("path", { class: "vm-land", d: world.land }));

    // Largest first, so small countries stay on top and can be pointed at.
    countries.forEach((country) => {
      const [x, y] = world.centroids[country.code];
      const radius = Math.min(26, 5 + 3 * Math.sqrt(country.count));
      const group = svgEl("g", { class: "vm-dot" });
      const title = svgEl("title");
      title.textContent = `${country.name}: ${plural(country.count, "visit", "visits")}`;
      group.appendChild(title);
      group.appendChild(svgEl("circle", { class: "vm-halo", cx: x, cy: y, r: radius }));
      group.appendChild(svgEl("circle", { class: "vm-core", cx: x, cy: y, r: 2.6 }));
      svg.appendChild(group);
    });

    mapBox.replaceChildren(svg);

    const since = data.since ? monthYear(data.since) : "";
    const total = Math.max(data.total || 0, countries.reduce((sum, c) => sum + c.count, 0));
    if (!total) {
      summary.textContent = `Counting began in ${since || "December 2026"}. The map fills in as visits arrive.`;
      return;
    }

    summary.textContent =
      `${plural(total, "visit", "visits")} from ${plural(countries.length, "country", "countries")}` +
      (since ? ` since ${since}.` : ".");

    topList.replaceChildren();
    countries.slice(0, 5).forEach((country) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      const count = document.createElement("span");
      name.textContent = country.name;
      count.textContent = country.count.toLocaleString("en-US");
      item.append(name, count);
      topList.appendChild(item);
    });

    if (data.updated && updated) {
      const day = new Date(data.updated);
      if (!Number.isNaN(day.getTime())) {
        updated.textContent = ` Updated ${day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}.`;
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
