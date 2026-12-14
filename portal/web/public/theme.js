// Re-apply a manually chosen theme before first paint; next-themes takes over
// once the app mounts. A separate file because the portal's CSP
// (default-src 'self') blocks inline scripts.
try {
  const t = localStorage.getItem('theme');
  if (t === 'light' || t === 'dark') document.documentElement.classList.add(t);
} catch {}
