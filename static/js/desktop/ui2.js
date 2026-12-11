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
  window.SMUI = { esc, api, toast, when, ago, copy, confirm, isAdmin };
})();
