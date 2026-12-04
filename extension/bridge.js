// Puente entre la página y la extensión (world aislado).
window.addEventListener('message', event => {
  if (event.source !== window || !event.data || event.data.__weareEvents !== true) return;
  const { type, data } = event.data;
  if (type !== 'dl' && type !== 'ids') return;
  try { chrome.runtime.sendMessage({ type: `page:${type}`, data }).catch(() => {}); } catch (e) { /* extensión recargada */ }
});
