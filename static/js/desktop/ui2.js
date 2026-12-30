/* Small helpers shared by the Port → App, Private App, Runbooks and Scratchpad apps. */
(function () {
  if (window.SMUI) return;
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = async (url, method = 'GET', body) => {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    let r, j = {};
    try { r = await fetch(url, opt); } catch (e) { return { success: false, error: 'Network error' }; }
    try { j = await r.json(); } catch (_) {}
    if (!r.ok && !j.error) j.error = r.status === 403 ? 'No access' : `HTTP ${r.status}`;
    if (!r.ok) j.success = false;
    return j;
  };
  const toast = (m, k = 'info') => { if (window.showToast) window.showToast(m, k); };
  const when = (iso) => iso ? new Date(iso).toLocaleString() : '';
  const ago = (iso) => {
    if (!iso) return '';
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return Math.floor(s / 86400) + ' d ago';
  };
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast('Copied', 'success'); return true; }
    catch (_) {
      const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (__) {}
      t.remove(); toast(ok ? 'Copied' : 'Copy failed', ok ? 'success' : 'error'); return ok;
    }
  };
  const confirm = (o) => window.DesktopModal ? DesktopModal.confirm(o) : Promise.resolve(window.confirm(o.message || o.title));
  const isAdmin = () => !!(window.DesktopConfig && window.DesktopConfig.userRole === 'admin');
  // Follow a background job (Package Updates, SSL renew, live logs): calls onOutput(text) as it arrives and onDone(result) once.
  const pollJob = (base, id, hooks) => {
    let off = 0, stopped = false, fails = 0;
    (async () => {
      while (!stopped) {
        await new Promise((r) => setTimeout(r, 700));
        if (stopped) return;
        const r = await api(`${base}/job/${id}?offset=${off}`);
        if (stopped) return;
        if (!r.success && r.output === undefined) {
          if (++fails > 8) { hooks.onDone && hooks.onDone({ exit_code: -1, error: r.error || 'Lost the job.' }); return; }
          continue;
        }
        fails = 0;
        if (r.output) hooks.onOutput && hooks.onOutput(r.output);
        off = r.offset;
        if (r.done) { stopped = true; hooks.onDone && hooks.onDone(r); return; }
      }
    })();
    return { stop: () => { stopped = true; }, cancel: () => api(`${base}/job/${id}/cancel`, 'POST', {}) };
  };
  const bytes = (n) => {
    if (n == null) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; n = Number(n);
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
  };
  // Results of the admin tools are kept (memory + localStorage) so reopening a window never re-runs a scan on the server.
  const mem = {};
  const cache = {
    get(key) {
      if (mem[key]) return mem[key];
      try { const v = JSON.parse(localStorage.getItem('shellman_cache:' + key) || 'null'); if (v && v.t) { mem[key] = v; return v; } } catch (_) {}
      return null;
    },
    set(key, v) {
      const o = { t: Date.now(), v }; mem[key] = o;
      try { const s = JSON.stringify(o); if (s.length < 1500000) localStorage.setItem('shellman_cache:' + key, s); } catch (_) {}
    },
    stamp(o) { return o ? 'Last checked ' + new Date(o.t).toLocaleString() : ''; }
  };
  window.SMUI = { esc, api, toast, when, ago, copy, confirm, isAdmin, pollJob, bytes, cache };
})();
