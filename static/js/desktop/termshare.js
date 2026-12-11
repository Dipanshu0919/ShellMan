/* ShellMan: Live Terminal Share dialog.
 * Opens from the terminal toolbar ("Share"). Creates a temporary view-only link to the active terminal tab.
 * Server side: services/terminal_share.py, routes/terminal.py (/api/terminal/share, /share/terminal/<token>).
 */
(function () {
  'use strict';
  if (window.TerminalShare) return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'success'); };
  const left = (exp) => {
    const s = Math.max(0, exp - Math.floor(Date.now() / 1000));
    if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m left`;
    return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s left`;
  };
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return r.json();
  };

  function open(sess, onChange) {
    if (!sess || !sess.sessionId) { toast('Connect the terminal first, then share it.', 'warning'); return; }
    const sid = sess.sessionId;
    const overlay = document.createElement('div');
    overlay.className = 'desktop-modal-backdrop';
    overlay.style.cssText = 'position:fixed; inset:0; background:rgba(var(--shade),0.75); backdrop-filter:blur(4px); display:flex; align-items:center; justify-content:center; z-index:100020; padding:1.25rem;';
    overlay.innerHTML = `
      <div style="width:100%; max-width:560px; max-height:88vh; display:flex; flex-direction:column; background:var(--bg-surface, var(--bg-system)); border:1px solid var(--sm-line-strong); border-radius:10px; box-shadow:0 20px 60px rgba(0,0,0,.5); color:var(--text-primary); overflow:hidden;">
        <div style="padding:.75rem 1rem; border-bottom:1px solid var(--sm-line-strong); display:flex; align-items:center; justify-content:space-between; gap:.5rem;">
          <span style="font-weight:700; font-size:.9rem;">Share terminal (view only)</span>
          <button type="button" class="btn btn-ghost btn-xs" data-act="close">Close</button>
        </div>
        <div style="padding:1rem; overflow:auto; display:flex; flex-direction:column; gap:.8rem;">
          <div style="font-size:.78rem; color:var(--text-secondary); line-height:1.5;">
            Give a teammate a temporary link to watch this terminal live. They cannot type. The link stops working when the timer ends,
            when you stop sharing, or when this terminal session closes. Viewers see output from the moment you start sharing.
          </div>
          <div id="tsNet" style="border:1px solid var(--sm-line-strong); border-radius:8px; padding:.65rem .75rem; display:flex; flex-direction:column; gap:.5rem;">
            <div style="font-size:.75rem; font-weight:700;">Public address</div>
            <div id="tsNetHint" style="font-size:.72rem; color:var(--text-muted); line-height:1.5;"></div>
            <div id="tsNetForm" style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap;">
              <select class="form-control" id="tsProv" style="width:auto; font-size:.78rem; padding:.3rem .5rem;">
                <option value="cloudflared">Cloudflare tunnel (no account)</option>
                <option value="ngrok">ngrok</option>
              </select>
              <button type="button" class="btn btn-secondary btn-sm" data-act="tunnel-start">Start tunnel</button>
            </div>
            <div id="tsTokenBox" style="display:none; align-items:center; gap:.4rem; flex-wrap:wrap;">
              <span id="tsTokenSaved" style="font-size:.72rem; color:var(--text-secondary);"></span>
              <input type="password" class="form-control" id="tsToken" placeholder="ngrok auth token" autocomplete="off" style="flex:1; min-width:180px; font-size:.75rem; padding:.3rem .5rem;">
              <button type="button" class="btn btn-secondary btn-xs" data-act="token-save">Save token</button>
              <button type="button" class="btn btn-ghost btn-xs" data-act="token-edit">Edit</button>
              <button type="button" class="btn btn-ghost btn-xs" data-act="token-remove" style="color:var(--c-bad);">Remove</button>
              <button type="button" class="btn btn-ghost btn-xs" data-act="token-cancel">Cancel</button>
            </div>
            <div id="tsNetOn" style="display:none; align-items:center; justify-content:space-between; gap:.5rem; flex-wrap:wrap;">
              <span id="tsNetUrl" style="font-size:.72rem; font-family:var(--font-mono); overflow-wrap:anywhere;"></span>
              <button type="button" class="btn btn-danger btn-xs" data-act="tunnel-stop">Stop tunnel</button>
            </div>
            <div id="tsNetErr" style="display:none; color:var(--c-bad); font-size:.72rem; line-height:1.5;"></div>
          </div>
          <div style="display:flex; align-items:center; gap:.5rem; flex-wrap:wrap;">
            <label style="font-size:.75rem; color:var(--text-muted);">Link valid for</label>
            <select class="form-control" id="tsMinutes" style="width:auto; font-size:.78rem; padding:.3rem .5rem;">
              <option value="15">15 minutes</option>
              <option value="30" selected>30 minutes</option>
              <option value="60">1 hour</option>
              <option value="120">2 hours</option>
              <option value="240">4 hours</option>
              <option value="480">8 hours</option>
            </select>
            <button type="button" class="btn btn-primary btn-sm" data-act="create">Create link</button>
          </div>
          <div id="tsErr" style="display:none; color:var(--c-bad); font-size:.75rem;"></div>
          <div id="tsList" style="display:flex; flex-direction:column; gap:.55rem;"></div>
          <div style="font-size:.7rem; color:var(--text-muted);">Anything shown on screen is visible to the viewer. Do not run commands that print passwords or keys while sharing.</div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    const listEl = overlay.querySelector('#tsList');
    const errEl = overlay.querySelector('#tsErr');
    let shares = [];
    let net = { running: false, url: null, available: {} };
    let editingToken = false;
    const base = () => net.url || location.origin;
    const isLocal = /^(localhost|127\.|\[?::1)/.test(location.hostname);
    const q = (sel) => overlay.querySelector(sel);

    const renderNet = () => {
      q('#tsNetForm').style.display = net.running ? 'none' : 'flex';
      q('#tsNetOn').style.display = net.running ? 'flex' : 'none';
      q('#tsNetUrl').textContent = net.running ? `Live: ${net.url}` : '';
      const prov = q('#tsProv').value;
      const saved = !!net.ngrok_token_saved;
      const box = q('#tsTokenBox');
      box.style.display = (prov === 'ngrok' && !net.running) ? 'flex' : 'none';
      const showInput = !saved || editingToken;
      q('#tsToken').style.display = showInput ? 'block' : 'none';
      q('#tsTokenSaved').style.display = showInput ? 'none' : 'inline';
      q('#tsTokenSaved').textContent = saved ? `ngrok auth token saved (${net.ngrok_token_hint || 'hidden'})` : '';
      box.querySelector('[data-act=token-save]').style.display = showInput ? '' : 'none';
      box.querySelector('[data-act=token-edit]').style.display = (saved && !editingToken) ? '' : 'none';
      box.querySelector('[data-act=token-remove]').style.display = (saved && !editingToken) ? '' : 'none';
      box.querySelector('[data-act=token-cancel]').style.display = (saved && editingToken) ? '' : 'none';
      let hint;
      if (net.running) hint = 'Links below use this public address. Through it only the share pages open: the login and the rest of ShellMan stay private. It closes by itself about 3 minutes after the last link ends.';
      else if (isLocal) hint = 'You opened ShellMan as ' + location.hostname + ', so a teammate cannot reach these links. Start a tunnel to get a public https address, or open ShellMan by an address your teammate can reach (LAN IP, Tailscale, domain).';
      else hint = 'Links use ' + location.origin + '. If your teammate cannot reach it, start a tunnel for a temporary public address.';
      const av = net.available || {};
      if (!net.running && prov && av[prov] === false) hint += ' ' + (prov === 'ngrok' ? 'ngrok' : 'cloudflared') + ' is not installed on the ShellMan machine.';
      q('#tsNetHint').textContent = hint;
    };
    const loadNet = async () => {
      try { const r = await (await fetch('/api/tunnel')).json(); if (r.success) { net = r; renderNet(); render(); } } catch (_) {}
    };
    q('#tsProv').onchange = renderNet;

    const render = () => {
      if (!shares.length) { listEl.innerHTML = '<div style="font-size:.75rem; color:var(--text-muted);">No active links for this terminal.</div>'; return; }
      listEl.innerHTML = shares.map((s) => {
        const url = base() + s.path;
        return `<div data-token="${esc(s.token)}" style="border:1px solid var(--sm-line-strong); border-radius:8px; padding:.6rem .7rem; display:flex; flex-direction:column; gap:.45rem;">
          <div style="display:flex; gap:.4rem;">
            <input type="text" readonly class="form-control" value="${esc(url)}" style="flex:1; min-width:0; font-family:var(--font-mono); font-size:.72rem; padding:.3rem .5rem;" data-sel>
            <button type="button" class="btn btn-secondary btn-sm" data-act="copy">Copy</button>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:.5rem; flex-wrap:wrap;">
            <span style="font-size:.72rem; color:var(--text-muted); font-family:var(--font-mono);">${s.viewers} watching &middot; ${left(s.expires_at)}</span>
            <button type="button" class="btn btn-danger btn-xs" data-act="stop">Stop sharing</button>
          </div>
        </div>`;
      }).join('');
    };

    const refresh = async () => {
      try {
        const r = await (await fetch(`/api/terminal/share?session_id=${encodeURIComponent(sid)}`)).json();
        if (r.success) { shares = r.shares || []; render(); if (onChange) onChange(shares.length); }
      } catch (_) {}
    };
    const timer = setInterval(refresh, 4000);
    const close = () => { clearInterval(timer); overlay.remove(); };

    overlay.addEventListener('click', async (ev) => {
      if (ev.target === overlay) return close();
      const inp = ev.target.closest('[data-sel]');
      if (inp) inp.select();
      const btn = ev.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'close') return close();
      if (act === 'create') {
        errEl.style.display = 'none';
        btn.disabled = true;
        try {
          const r = await post('/api/terminal/share', { session_id: sid, minutes: parseInt(overlay.querySelector('#tsMinutes').value, 10) });
          if (!r.success) { errEl.textContent = r.error || 'Could not create the link.'; errEl.style.display = 'block'; }
          else {
            await refresh();
            try { await navigator.clipboard.writeText(base() + r.path); toast('Link copied. Send it to your teammate.'); } catch (_) {}
          }
        } catch (e) { errEl.textContent = 'Request failed: ' + e; errEl.style.display = 'block'; }
        btn.disabled = false;
      } else if (act === 'tunnel-start') {
        const err = q('#tsNetErr'); err.style.display = 'none';
        btn.disabled = true; btn.textContent = 'Starting...';
        try {
          const r = await post('/api/tunnel/start', { provider: q('#tsProv').value, authtoken: editingToken || !net.ngrok_token_saved ? q('#tsToken').value : '' });
          if (!r.success) { err.textContent = r.error || 'Could not start the tunnel.'; err.style.display = 'block'; }
          else { q('#tsToken').value = ''; editingToken = false; toast('Tunnel is live'); net = r; }
        } catch (e) { err.textContent = 'Request failed: ' + e; err.style.display = 'block'; }
        btn.disabled = false; btn.textContent = 'Start tunnel';
        renderNet(); render();
      } else if (act === 'token-edit') { editingToken = true; q('#tsToken').value = ''; renderNet(); q('#tsToken').focus();
      } else if (act === 'token-cancel') { editingToken = false; q('#tsToken').value = ''; renderNet();
      } else if (act === 'token-save' || act === 'token-remove') {
        const err = q('#tsNetErr'); err.style.display = 'none';
        const val = act === 'token-save' ? q('#tsToken').value.trim() : '';
        if (act === 'token-save' && !val) { err.textContent = 'Paste the ngrok auth token first.'; err.style.display = 'block'; return; }
        const r = await post('/api/tunnel/ngrok-token', { token: val });
        if (!r.success) { err.textContent = r.error || 'Could not save the token.'; err.style.display = 'block'; return; }
        net.ngrok_token_saved = r.ngrok_token_saved; net.ngrok_token_hint = r.ngrok_token_hint;
        editingToken = false; q('#tsToken').value = '';
        toast(act === 'token-save' ? 'ngrok token saved' : 'ngrok token removed', 'info');
        renderNet();
      } else if (act === 'tunnel-stop') {
        btn.disabled = true;
        const r = await post('/api/tunnel/stop', {});
        net = r; btn.disabled = false; toast('Tunnel closed', 'info'); renderNet(); render();
      } else if (act === 'copy') {
        const row = btn.closest('[data-token]');
        const val = row.querySelector('input').value;
        try { await navigator.clipboard.writeText(val); toast('Link copied'); }
        catch (_) { row.querySelector('input').select(); document.execCommand('copy'); toast('Link copied'); }
      } else if (act === 'stop') {
        const row = btn.closest('[data-token]');
        btn.disabled = true;
        await post('/api/terminal/share/stop', { token: row.dataset.token });
        toast('Sharing stopped', 'info');
        refresh();
      }
    });
    renderNet(); loadNet(); refresh();
  }

  window.TerminalShare = { open };
})();
