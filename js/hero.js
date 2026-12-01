/*
 * Hero animation: the simplex method walking the vertices of a polytope.
 *
 * A dodecahedron (every vertex has exactly three neighbours, like a
 * nondegenerate linear program in three variables) turns slowly. For a random
 * objective c, the walk pivots from the current vertex to the neighbour that
 * improves c the most, until no neighbour improves. It marks the optimum with
 * its supporting line, then draws a new objective and re-optimizes from there.
 */
(() => {
  const hero = document.querySelector("[data-hero]");
  const canvas = document.querySelector("[data-hero-canvas]");
  if (!hero || !canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const INK = "27, 28, 34";
  const CRIMSON = "156, 47, 44";
  const PIVOT_MS = 950;
  const REST_MS = 2100;
  const FADE_MS = 5200;

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // ----- Polytope -----
  const phi = (1 + Math.sqrt(5)) / 2;
  const inv = 1 / phi;
  const raw = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) raw.push([x, y, z]);
  for (const a of [-inv, inv]) {
    for (const b of [-phi, phi]) {
      raw.push([0, a, b], [a, b, 0], [b, 0, a]);
    }
  }
  const norm = Math.sqrt(3);
  const verts = raw.map((v) => v.map((t) => t / norm));

  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const edgeLength = (2 * inv) / norm;
  const edges = [];
  const neighbours = verts.map(() => []);
  for (let i = 0; i < verts.length; i++) {
    for (let j = i + 1; j < verts.length; j++) {
      if (dist(verts[i], verts[j]) < edgeLength * 1.02) {
        edges.push([i, j]);
        neighbours[i].push(j);
        neighbours[j].push(i);
      }
    }
  }

  const dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];

  // Deterministic pseudo-random numbers, so the walk is the same on each visit.
  let seed = 20261201;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const randomDirection = () => {
    const u = random() * 2 - 1;
    const t = random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    return [s * Math.cos(t), s * Math.sin(t), u];
  };

  const optimumOf = (c) => {
    let best = 0;
    for (let i = 1; i < verts.length; i++) {
      if (dot(verts[i], c) > dot(verts[best], c)) best = i;
    }
    return best;
  };

  // ----- Walk state -----
  let objective = randomDirection();
  let current = optimumOf(objective.map((t) => -t)); // start at the worst vertex
  let next = -1;
  let phaseStart = 0;
  let resting = false;
  const trail = []; // {from, to, born, done}

  const improvingNeighbour = () => {
    let best = -1;
    let bestGain = 1e-9;
    for (const n of neighbours[current]) {
      const gain = dot(verts[n], objective) - dot(verts[current], objective);
      if (gain > bestGain) {
        bestGain = gain;
        best = n;
      }
    }
    return best;
  };

  const newObjective = () => {
    for (let tries = 0; tries < 40; tries++) {
      const c = randomDirection();
      // Ask for an optimum on the far side, so each walk takes a few pivots.
      if (dot(verts[optimumOf(c)], verts[current]) < -0.2) return c;
    }
    return verts[current].map((t) => -t);
  };

  const step = (now) => {
    if (resting) {
      if (now - phaseStart < REST_MS) return;
      resting = false;
      objective = newObjective();
      next = -1;
    }
    if (next < 0) {
      next = improvingNeighbour();
      if (next < 0) {
        resting = true;
        phaseStart = now;
        return;
      }
      phaseStart = now;
      trail.push({ from: current, to: next, born: now, done: false });
    }
    if (now - phaseStart >= PIVOT_MS) {
      trail[trail.length - 1].done = true;
      current = next;
      next = -1;
      step(now);
    }
  };

  // ----- View -----
  let width = 0;
  let height = 0;
  let centreX = 0;
  let centreY = 0;
  let radius = 0;
  let strength = 1;
  let yaw = 0.6;
  let tiltX = 0;
  let tiltY = 0;
  let targetTiltX = 0;
  let targetTiltY = 0;

  const resize = () => {
    const rect = hero.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (width < 680) {
      centreX = width * 0.74;
      centreY = height * 0.4;
      radius = Math.min(height * 0.3, width * 0.36);
      strength = 0.55;
    } else {
      centreX = width * 0.5 + Math.min(width - 64, 1240) * 0.345;
      centreY = height * 0.55;
      radius = Math.min(height * 0.33, width * 0.15);
      strength = 1;
    }
  };

  const rotate = (v) => {
    const cy = Math.cos(yaw + tiltX);
    const sy = Math.sin(yaw + tiltX);
    const pitch = 0.42 + tiltY;
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const x = v[0] * cy + v[2] * sy;
    const z0 = -v[0] * sy + v[2] * cy;
    const y = v[1] * cp - z0 * sp;
    const z = v[1] * sp + z0 * cp;
    return [x, y, z];
  };

  const project = (r) => {
    const f = 3.4 / (3.4 - r[2]);
    return [centreX + r[0] * radius * f, centreY - r[1] * radius * f, r[2]];
  };

  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

  const draw = (now) => {
    ctx.clearRect(0, 0, width, height);
    const points = verts.map((v) => project(rotate(v)));
    const depth = (z) => 0.5 + z * 0.5; // 0 at the back, 1 at the front

    ctx.lineCap = "round";

    // Edges of the polytope
    for (const [i, j] of edges) {
      const d = depth((points[i][2] + points[j][2]) / 2);
      ctx.strokeStyle = `rgba(${INK}, ${(0.07 + 0.3 * d) * strength})`;
      ctx.lineWidth = 0.7 + 0.5 * d;
      ctx.beginPath();
      ctx.moveTo(points[i][0], points[i][1]);
      ctx.lineTo(points[j][0], points[j][1]);
      ctx.stroke();
    }

    // Vertices
    for (const p of points) {
      const d = depth(p[2]);
      ctx.fillStyle = `rgba(${INK}, ${(0.12 + 0.4 * d) * strength})`;
      ctx.beginPath();
      ctx.arc(p[0], p[1], 1.2 + 0.9 * d, 0, Math.PI * 2);
      ctx.fill();
    }

    // The path of pivots, fading with age
    let headX = points[current][0];
    let headY = points[current][1];
    for (let k = trail.length - 1; k >= 0; k--) {
      const seg = trail[k];
      const age = now - seg.born;
      if (age > FADE_MS + PIVOT_MS) {
        trail.splice(k, 1);
        continue;
      }
      const t = seg.done ? 1 : ease(Math.min(1, age / PIVOT_MS));
      const a = points[seg.from];
      const b = points[seg.to];
      const x = a[0] + (b[0] - a[0]) * t;
      const y = a[1] + (b[1] - a[1]) * t;
      const fade = 1 - Math.max(0, age - PIVOT_MS) / FADE_MS;
      ctx.strokeStyle = `rgba(${CRIMSON}, ${0.85 * fade * strength})`;
      ctx.lineWidth = 1.9;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(x, y);
      ctx.stroke();
      if (!seg.done) {
        headX = x;
        headY = y;
      }
    }

    // Supporting line of the objective at the optimum
    if (resting) {
      const since = now - phaseStart;
      const appear = Math.min(1, since / 500) * Math.min(1, (REST_MS - since) / 400);
      const c = rotate(objective);
      const len = Math.hypot(c[0], c[1]) || 1;
      const px = (-c[1] / len) * radius * 0.62;
      const py = (-c[0] / len) * radius * 0.62;
      ctx.save();
      ctx.setLineDash([5, 6]);
      ctx.strokeStyle = `rgba(${CRIMSON}, ${0.6 * appear * strength})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(headX - px, headY - py);
      ctx.lineTo(headX + px, headY + py);
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = `rgba(${CRIMSON}, ${0.5 * appear * strength})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(headX, headY, 8 + 3 * Math.sin(since / 260), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Current basic feasible solution
    ctx.fillStyle = `rgba(${CRIMSON}, ${0.95 * strength})`;
    ctx.beginPath();
    ctx.arc(headX, headY, 3.6, 0, Math.PI * 2);
    ctx.fill();
  };

  // ----- Loop -----
  let running = false;
  let visible = true;
  let last = 0;
  let clock = 0; // animation time, which stops while the hero is off screen

  const frame = (time) => {
    if (!running) return;
    const delta = Math.min(64, time - (last || time));
    last = time;
    clock += delta;
    yaw += delta * 0.00011;
    tiltX += (targetTiltX - tiltX) * 0.05;
    tiltY += (targetTiltY - tiltY) * 0.05;
    step(clock);
    draw(clock);
    requestAnimationFrame(frame);
  };

  const start = () => {
    if (running || !visible || document.hidden || reduceMotion.matches) return;
    running = true;
    last = 0;
    requestAnimationFrame(frame);
  };

  const stop = () => {
    running = false;
  };

  const drawStill = () => {
    // One finished walk, for visitors who prefer no motion.
    trail.length = 0;
    resting = false;
    next = -1;
    let guard = 0;
    let n = improvingNeighbour();
    while (n >= 0 && guard++ < 30) {
      trail.push({ from: current, to: n, born: 0, done: true });
      current = n;
      n = improvingNeighbour();
    }
    draw(0);
  };

  resize();
  if (reduceMotion.matches) {
    drawStill();
  } else {
    start();
  }

  window.addEventListener("resize", () => {
    resize();
    if (!running) draw(clock);
  });

  hero.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    const rect = hero.getBoundingClientRect();
    targetTiltX = ((event.clientX - rect.left) / rect.width - 0.5) * 0.7;
    targetTiltY = ((event.clientY - rect.top) / rect.height - 0.5) * 0.45;
  });

  hero.addEventListener("pointerleave", () => {
    targetTiltX = 0;
    targetTiltY = 0;
  });

  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      if (visible) start();
      else stop();
    }).observe(hero);
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else start();
  });
})();
