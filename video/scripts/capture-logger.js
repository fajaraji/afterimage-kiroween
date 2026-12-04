// Observation-only logger, injected with `agent-browser --init-script`.
// It changes nothing in the page: one passive capture-phase click listener and one
// PerformanceObserver. It never reads or stores URLs, so case IDs cannot reach the log.
(() => {
  if (window.__afterimageLog) return;
  const log = {
    timeOrigin: performance.timeOrigin,
    clicks: [],
    commands: [],
  };
  window.__afterimageLog = log;
  const r = (n) => Math.round(n * 10) / 10;

  addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    const target = el.closest('button, a, [role="button"], input, summary') || el;
    const b = target.getBoundingClientRect();
    const label = (target.getAttribute('aria-label') || target.textContent || '')
      .replace(/\s+/g, ' ').trim().slice(0, 60);
    log.clicks.push({
      t: r(e.timeStamp),
      x: r(e.clientX),
      y: r(e.clientY),
      box: { x: r(b.x), y: r(b.y), width: r(b.width), height: r(b.height) },
      label,
    });
  }, { capture: true, passive: true });

  try {
    new PerformanceObserver((list) => {
      for (const en of list.getEntries()) {
        let path = '';
        try { path = new URL(en.name).pathname; } catch { continue; }
        if (!/\/commands$/.test(path)) continue;
        log.commands.push({
          t: r(en.startTime),
          responseEnd: r(en.responseEnd),
          status: en.responseStatus || 0,
        });
      }
    }).observe({ type: 'resource', buffered: true });
  } catch { /* observation is best effort */ }
})();
