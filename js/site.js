/* Small page behaviours. */
(() => {
  // Looping previews stay still for visitors who prefer reduced motion,
  // and play only while they are on screen.
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const videos = document.querySelectorAll("video[data-autoplay]");
  if (!videos.length) return;

  if (reduceMotion.matches) {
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
