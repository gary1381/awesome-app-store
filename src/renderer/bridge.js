// In the desktop app, preload.cjs provides window.aas over IPC. In a browser
// (web mode, src/server.js), the same interface is built on fetch + SSE.
(function () {
  if (window.aas) return;
  const fromHash = location.hash.match(/[#&]t=([\w-]+)/);
  if (fromHash) {
    sessionStorage.setItem('aas-token', fromHash[1]);
    history.replaceState(null, '', location.pathname); // app.js picks the start page by mode
  }
  const token = sessionStorage.getItem('aas-token') || '';

  async function post(path, method, args) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AAS-Token': token },
      body: JSON.stringify({ method, args }),
    });
    const j = await res.json();
    if (!j.ok) { const err = new Error(j.error); err.log = j.log; throw err; }
    return j.result;
  }

  window.aas = {
    desktop: false,
    invoke: (method, ...args) => post('/api/invoke', method, args),
    async native(method, ...args) {
      if (method === 'openAppWindow') return Boolean(window.open(args[0].url, '_blank'));
      if (method === 'openExternal') return Boolean(window.open(args[0], '_blank', 'noopener'));
      if (method === 'terminal') return post('/api/native', 'terminal', args);
      return null;                    // no file dialogs or folders in a browser
    },
    onEvent(fn) {
      const es = new EventSource('/api/events?t=' + encodeURIComponent(token));
      es.onmessage = (ev) => fn(JSON.parse(ev.data));
      return () => es.close();
    },
  };
})();
