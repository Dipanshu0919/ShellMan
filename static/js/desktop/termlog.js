/**
 * Terminal recordings (Settings > Terminal Recordings, administrator only):
 * which account ran which command on which server, and what it printed.
 */
(function () {
  if (window.ShellmanTermLogUI) return;

  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = async (url, method = 'GET', body) => {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(url, opt);
    let j = {};
    try { j = await r.json(); } catch (_) {}
    if (!r.ok && !j.error) j.error = `HTTP ${r.status}`;
    return j;
  };
  const when = (iso) => iso ? new Date(iso).toLocaleString() : '';
  const clock = (iso) => iso ? new Date(iso).toLocaleTimeString() : '';
  const size = (n) => !n ? '0' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const duration = (a, b) => {
    if (!a) return '';
    const s = Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 1000));
    if (s < 60) return s + ' s';
    if (s < 3600) return Math.floor(s / 60) + ' min';
    return Math.floor(s / 3600) + ' h ' + Math.floor((s % 3600) / 60) + ' min';
  };

  if (!document.getElementById('smTermLogCss')) {
    const st = document.createElement('style');
    st.id = 'smTermLogCss';
    st.textContent = `
      .tl-root{display:flex;flex-direction:column;gap:1.25rem}
      .tl-card{padding:1.25rem 1.4rem}
      .tl-title{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap;font-weight:700;font-size:.92rem;color:var(--text-primary);margin-bottom:.4rem}
      .tl-desc{font-size:.8rem;line-height:1.6;color:var(--text-muted)}
      .tl-toggle{display:flex;gap:.85rem;align-items:flex-start;padding:.9rem 1rem;margin:1.1rem 0;border:1px solid rgba(var(--wash),.08);border-radius:var(--radius-sm);background:rgba(var(--wash),.03);cursor:pointer}
      .tl-toggle input{margin-top:3px;flex:none}
      .tl-toggle b{display:block;font-size:.84rem;color:var(--text-primary);margin-bottom:.3rem}
      .tl-toggle span{display:block;font-size:.78rem;line-height:1.6;color:var(--text-muted)}
      .tl-warn{font-size:.8rem;line-height:1.5;color:var(--c-bad);margin-bottom:.9rem}
      .tl-row{display:flex;gap:1rem;align-items:flex-end;flex-wrap:wrap}
      .tl-field label{display:block;font-size:.74rem;color:var(--text-muted);margin-bottom:.4rem}
      .tl-field .form-control,.tl-bar .form-control{height:36px;min-height:36px;font-size:.82rem;padding:0 .8rem}
      .tl-row .btn,.tl-title .btn{height:36px;min-height:36px;padding:0 1.2rem;font-size:.8rem}
      .tl-msg{font-size:.78rem;align-self:center}
      .tl-bar{display:flex;gap:.75rem;flex-wrap:wrap;margin-bottom:1.1rem}
      .tl-bar input{flex:1;min-width:200px}
      .tl-wrap{border:1px solid rgba(var(--wash),.08);border-radius:var(--radius-sm);overflow:auto}
      .tl-table{width:100%;border-collapse:collapse;font-size:.82rem;color:var(--text-primary)}
      .tl-table th{padding:.75rem 1rem;text-align:left;font-size:.68rem;font-weight:600;text-transform:uppercase;letter-spacing:.07em;color:var(--text-muted);background:rgba(var(--wash),.04);white-space:nowrap}
      .tl-table td{padding:.85rem 1rem;border-top:1px solid rgba(var(--wash),.06);vertical-align:middle}
      .tl-table td.nw{white-space:nowrap}
      .tl-actions{display:flex;gap:.5rem;justify-content:flex-end}
      .tl-actions .btn,.tl-foot .btn,.tl-title .btn{height:32px;min-height:32px;padding:0 .9rem;font-size:.76rem}
      .tl-foot{display:flex;justify-content:space-between;align-items:center;gap:1rem;margin-top:1rem;font-size:.78rem;color:var(--text-muted)}
      .tl-foot span.tl-pager{display:flex;gap:.5rem}
      .tl-empty{padding:2rem 1rem;text-align:center;font-size:.82rem;color:var(--text-muted)}
      .tl-live{color:var(--c-ok);font-weight:600;margin-left:.4rem}
      .tl-bad{color:var(--c-bad);font-weight:600}
      .tl-muted{color:var(--text-muted)}
      .tl-meta{font-size:.8rem;line-height:1.7;color:var(--text-muted);margin-bottom:1.1rem}
      .tl-cmd{border:1px solid rgba(var(--wash),.08);border-radius:var(--radius-sm);margin-bottom:.6rem;overflow:hidden;background:rgba(var(--wash),.02)}
      .tl-cmd-h{display:flex;align-items:center;gap:1rem;padding:.75rem 1rem;cursor:pointer;min-width:0}
      .tl-cmd-h:hover{background:rgba(var(--wash),.05)}
      .tl-time{font:.72rem var(--font-mono,monospace);color:var(--text-muted);white-space:nowrap}
      .tl-text{font:.82rem var(--font-mono,monospace);color:var(--text-primary);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .tl-tag{flex:none;font:600 .64rem var(--font-mono,monospace);letter-spacing:.06em;padding:.25rem .5rem;border:1px solid currentColor;border-radius:5px;color:var(--text-muted)}
      .tl-size{flex:none;font-size:.74rem;color:var(--text-muted)}
      .tl-out{margin:0;padding:1rem 1.1rem;max-height:300px;overflow:auto;font:.78rem/1.6 var(--font-mono,monospace);color:var(--text-secondary);border-top:1px solid rgba(var(--wash),.08);background:rgba(0,0,0,.18);white-space:pre}
      .tl-screen{padding:.8rem 1.1rem;font-size:.76rem;line-height:1.5;color:var(--text-muted);border-top:1px solid rgba(var(--wash),.08)}
      .tl-screen code{font-family:var(--font-mono,monospace);color:var(--text-secondary)}
    `;
    document.head.appendChild(st);
  }

  const UI = {
    async mount(root) {
      this.root = root;
      this.stop();
      this.state = { offset: 0, q: '', user: '' };
      this.list();
    },
    stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },

    // ───────────────────────── list of sessions
    list() {
      this.stop();
      const root = this.root;
      root.innerHTML = `<div class="tl-root">
        <div class="settings-card tl-card"><div class="tl-title">Recording settings</div>
          <div class="tl-desc">Every terminal session on this ShellMan: who opened it, on which server, each command they ran and, when switched on, what it printed. Only administrators can see this.</div>
          <div id="tlCfg"></div></div>
        <div class="settings-card tl-card">
          <div class="tl-bar">
            <input class="form-control" id="tlQ" placeholder="Search user, server, IP, command or output…">
            <select class="form-control" id="tlUser" style="width:auto;min-width:140px"><option value="">All users</option></select>
          </div>
          <div class="tl-wrap" id="tlList"></div>
          <div class="tl-foot"><span id="tlCount"></span>
            <span class="tl-pager"><button class="btn btn-secondary" id="tlPrev">Newer</button><button class="btn btn-secondary" id="tlNext">Older</button></span></div>
        </div></div>`;
      const R = (s) => root.querySelector(s);
      let t = null;
      R('#tlQ').value = this.state.q;
      R('#tlQ').oninput = (e) => { clearTimeout(t); t = setTimeout(() => { this.state.q = e.target.value; this.state.offset = 0; this.load(); }, 300); };
      R('#tlUser').onchange = (e) => { this.state.user = e.target.value; this.state.offset = 0; this.load(); };
      R('#tlPrev').onclick = () => { this.state.offset = Math.max(0, this.state.offset - this.page); this.load(); };
      R('#tlNext').onclick = () => { this.state.offset += this.page; this.load(); };
      this.page = 50;
      this.load();
    },

    async load() {
      const s = this.state, root = this.root;
      const p = new URLSearchParams({ offset: s.offset });
      if (s.q) p.set('q', s.q);
      if (s.user) p.set('user', s.user);
      const r = await api('/api/termlog/sessions?' + p);
      if (!root.isConnected) return;
      if (!r.success) { root.querySelector('#tlList').innerHTML = `<div class="tl-empty">${esc(r.error || 'Could not load')}</div>`; return; }
      this.page = r.page || 50;
      this.paintCfg(r.config || {});
      const sel = root.querySelector('#tlUser');
      sel.innerHTML = '<option value="">All users</option>' + (r.users || []).map(u => `<option value="${esc(u)}" ${u === s.user ? 'selected' : ''}>${esc(u)}</option>`).join('');
      const rows = r.items || [];
      root.querySelector('#tlList').innerHTML = rows.length ? `<table class="tl-table"><thead><tr><th>Started</th><th>User</th><th>Server</th><th>IP</th><th>Commands</th><th>Length</th><th>Output</th><th></th></tr></thead><tbody>${rows.map(x => `
        <tr><td class="nw">${esc(when(x.started))}</td><td>${esc(x.user)}</td><td>${esc(x.server)}</td><td class="nw">${esc(x.ip)}</td>
        <td>${x.commands}</td><td class="nw">${esc(duration(x.started, x.live ? null : (x.ended || x.last)))}${x.live ? '<span class="tl-live">live</span>' : ''}</td>
        <td class="nw">${x.with_output ? esc(size(x.size)) + (x.truncated ? ' <span class="tl-bad">limit</span>' : '') : '<span class="tl-muted">not recorded</span>'}</td>
        <td><div class="tl-actions"><button class="btn btn-secondary" data-view="${x.id}">View</button>
        ${x.ended ? `<button class="btn btn-secondary" data-del="${x.id}" style="color:var(--c-bad)">Delete</button>` : ''}</div></td></tr>`).join('')}</tbody></table>`
        : '<div class="tl-empty">No terminal session recorded yet.</div>';
      root.querySelector('#tlCount').textContent = `${rows.length ? s.offset + 1 : 0}-${s.offset + rows.length} of ${r.total || 0}`;
      root.querySelectorAll('[data-view]').forEach(b => b.onclick = () => this.open(Number(b.dataset.view)));
      root.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        const ok = window.DesktopModal ? await DesktopModal.confirm({ title: 'Delete recording', message: 'Delete this recording? This cannot be undone.', confirmText: 'Delete', isDanger: true }) : confirm('Delete this recording?');
        if (!ok) return;
        const d = await api('/api/termlog/sessions/' + b.dataset.del, 'DELETE');
        if (d.success) this.load(); else if (window.showToast) showToast(d.error || 'Could not delete', 'error');
      });
    },

    paintCfg(c) {
      const box = this.root.querySelector('#tlCfg'); if (!box) return;
      if (box.dataset.set) return;                       // keep what the administrator is typing
      box.dataset.set = '1';
      box.innerHTML = `
        ${c.record_terminal ? '' : '<div class="tl-warn" style="margin-top:1rem">Terminal recording is off. Turn on "Record typed terminal commands" in Settings &gt; Audit Log.</div>'}
        <label class="tl-toggle">
          <input type="checkbox" id="tlOut" ${c.record_output ? 'checked' : ''}>
          <div><b>Also record what each command prints</b>
          <span>Off by default. Output can contain secrets, for example a command that prints a key or a config file. Turn it on only when everyone using this ShellMan knows. Members and viewers see the line "This session is recorded" when they open a terminal. Passwords typed at a prompt are never stored.</span></div>
        </label>
        <div class="tl-row">
          <div class="tl-field"><label for="tlDays">Delete recordings older than (days, 0 keeps them)</label><input class="form-control" id="tlDays" type="number" min="0" max="3650" value="${c.output_days ?? 30}" style="width:150px"></div>
          <button class="btn btn-primary" id="tlSave">Save</button><span class="tl-msg" id="tlMsg"></span>
        </div>`;
      box.querySelector('#tlSave').onclick = async () => {
        const m = box.querySelector('#tlMsg');
        const r = await api('/api/audit/settings', 'PUT', { record_output: box.querySelector('#tlOut').checked ? 1 : 0, output_days: box.querySelector('#tlDays').value });
        m.textContent = r.success ? 'Saved. New sessions follow this.' : (r.error || 'Failed');
        m.style.color = r.success ? 'var(--c-ok)' : 'var(--c-bad)';
      };
    },

    // ───────────────────────── one session
    async open(id) {
      this.stop();
      this.id = id; this.seen = 0; this.filter = '';
      this.root.innerHTML = '<div class="tl-root"><div class="settings-card tl-card tl-meta">Loading…</div></div>';
      const r = await api('/api/termlog/sessions/' + id);
      if (!r.success) { this.root.innerHTML = `<div class="tl-root"><div class="settings-card tl-card"><div class="tl-empty">${esc(r.error || 'Could not load')}</div><div class="tl-actions"><button class="btn btn-secondary" id="tlBack">Back</button></div></div></div>`; this.root.querySelector('#tlBack').onclick = () => this.list(); return; }
      const s = r.session;
      this.root.innerHTML = `<div class="tl-root"><div class="settings-card tl-card">
          <div class="tl-title"><span>${esc(s.user)} on ${esc(s.server)}</span>
            <span class="tl-actions"><a class="btn btn-secondary" href="/api/termlog/sessions/${id}/download" style="display:inline-flex;align-items:center">Download .txt</a><button class="btn btn-secondary" id="tlBack">Back</button></span></div>
          <div class="tl-meta" id="tlMeta"></div>
          ${s.with_output ? '' : '<div class="tl-meta">Output was not recorded for this session, only the commands.</div>'}
          <div class="tl-bar"><input class="form-control" id="tlF" placeholder="Filter commands…"></div>
          <div id="tlCmds"></div>
        </div></div>`;
      const R = (q) => this.root.querySelector(q);
      R('#tlBack').onclick = () => this.list();
      R('#tlF').oninput = (e) => { this.filter = e.target.value.toLowerCase(); this.applyFilter(); };
      this.paintMeta(s);
      this.add(r.entries);
      if (s.live) this.timer = setInterval(() => this.poll(), 3000);
    },
    paintMeta(s) {
      const m = this.root.querySelector('#tlMeta'); if (!m) return;
      m.innerHTML = `${esc(when(s.started))} · ${esc(duration(s.started, s.live ? null : (s.ended || s.last)))} · IP ${esc(s.ip || 'unknown')} · ${s.commands} command${s.commands === 1 ? '' : 's'} · ${s.live ? '<span class="tl-live" style="margin-left:0">live</span>' : 'ended'}${s.truncated ? ' · <span class="tl-bad">output limit reached</span>' : ''}`;
    },
    async poll() {
      if (!this.root.isConnected || !this.root.querySelector('#tlCmds')) return this.stop();
      const r = await api(`/api/termlog/sessions/${this.id}?since=${this.seen}`);
      if (!r.success) return;
      this.paintMeta(r.session);
      this.add(r.entries);
      this.refreshOpen();
      if (!r.session.live) this.stop();
    },
    add(entries) {
      const box = this.root.querySelector('#tlCmds'); if (!box) return;
      if (!this.seen && !entries.length) box.innerHTML = '<div class="tl-empty">No command was run yet.</div>';
      else if (entries.length && !this.seen) box.innerHTML = '';
      for (const e of entries) {
        this.seen = Math.max(this.seen, e.seq);
        const d = document.createElement('div');
        d.className = 'tl-cmd'; d.dataset.id = e.id; d.dataset.text = e.command.toLowerCase();
        const shown = e.echo && e.echo !== e.command && !e.echo.endsWith(e.command);
        d.innerHTML = `<div class="tl-cmd-h"><span class="tl-time">${esc(clock(e.ts))}</span><span class="tl-text" title="${esc(e.command)}">${esc(e.command)}</span>
          ${e.fullscreen ? '<span class="tl-tag">FULL SCREEN</span>' : ''}${e.out_len ? `<span class="tl-size">${esc(size(e.out_len))}</span>` : ''}</div><div class="tl-body" hidden></div>`;
        d.querySelector('.tl-cmd-h').onclick = () => this.toggle(d, e, shown);
        box.appendChild(d);
      }
      this.applyFilter();
    },
    async toggle(d, e, shown) {
      const body = d.querySelector('.tl-body');
      if (!body.hidden) { body.hidden = true; d.dataset.open = ''; return; }
      body.hidden = false; d.dataset.open = '1';
      await this.fill(d, e, shown);
    },
    async fill(d, e, shown) {
      const body = d.querySelector('.tl-body');
      const o = await api('/api/termlog/entries/' + e.id);
      let h = '';
      if (e.echo && (shown || /\[Tab\]|\[history recall\]/.test(e.command))) h += `<div class="tl-screen">On screen: <code>${esc(e.echo)}</code></div>`;
      if (o.output) h += `<pre class="tl-out">${esc(o.output)}</pre>`;
      else h += `<div class="tl-screen">${o.fullscreen ? 'A full-screen program ran. Its screen is not stored.' : 'No output stored for this command.'}</div>`;
      if (o.cut) h += '<div class="tl-screen">Output cut at the size limit.</div>';
      body.innerHTML = h;
      d._entry = e; d._shown = shown;
    },
    refreshOpen() {
      this.root.querySelectorAll('.tl-cmd[data-open="1"]').forEach(d => { if (d._entry) this.fill(d, d._entry, d._shown); });
    },
    applyFilter() {
      this.root.querySelectorAll('.tl-cmd').forEach(d => { d.style.display = !this.filter || d.dataset.text.includes(this.filter) ? '' : 'none'; });
    }
  };

  window.ShellmanTermLogUI = UI;
})();
