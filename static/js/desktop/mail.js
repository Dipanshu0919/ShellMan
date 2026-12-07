/**
 * ShellMan OS: Mail (mail.js)
 * Self-hosted mail for a VPS. Postfix + Dovecot + OpenDKIM run on the server; this window sets them up
 * and is the web mail client (it reads mail over an IMAP connection tunnelled through SSH).
 */
DesktopAppsController.prototype.launchMail = function (params = {}) {
  const existing = WindowManager.getWindowByAppId('mail');
  if (existing) {
    if (existing.isMinimized) WindowManager.restoreWindow(existing.id);
    WindowManager.focusWindow(existing.id);
    return existing;
  }

  const sid = this.serverId;
  const base = `/api/servers/${sid}/mail`;
  const fetch = RequestScope.next();
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const api = async (path, body, method) => {
    const opt = (method === 'GET' || (body === undefined && !method)) ? {} : { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) };
    const r = await fetch(base + path, opt);
    let j; try { j = await r.json(); } catch (e) { j = { success: false, error: 'Bad response (' + r.status + ')' }; }
    return j;
  };
  const fmtSize = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n > 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';
  const fmtDate = (t) => {
    if (!t) return '';
    const d = new Date(t * 1000), n = new Date();
    return d.toDateString() === n.toDateString() ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  };
  const HD = 'font-size:.72rem;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-muted);';
  const nameOf = (a) => (a || '').replace(/<.*>/, '').replace(/"/g, '').trim() || (a || '');

  const S = { st: null, tab: 'mail', account: '', folder: 'INBOX', folders: [], msgs: [], total: 0, page: 0, q: '', cur: null, sel: null, domain: '', dns: null };

  const healthReports = new Map();
  let healthDomain = '';
  let healthMode = 'domain';
  const delivery = { query: '', report: null, error: '', pending: false, generation: 0 };

  const style = 'height:100%;display:flex;flex-direction:column;background:var(--bg-canvas);color:var(--text-primary);font-family:var(--font-sans);overflow:hidden;position:relative;';
  let root;
  const winObj = WindowManager.createWindow({
    appId: 'mail',
    multiInstance: false,
    title: `Mail - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M3 7l9 6 9-6"></path></svg>',
    width: 1080,
    height: 660,
    contentHtml: `<div id="mailRoot" style="${style}"></div>`,
    onInit: (bodyEl) => { root = bodyEl.querySelector('#mailRoot'); load(); },
  });

  const btn = (id, label, cls = 'btn-secondary') => `<button class="btn ${cls} btn-xs" id="${id}" style="font-size:.72rem;">${label}</button>`;
  const inp = 'class="form-control" style="font-size:.78rem;padding:.3rem .55rem;"';
  const alertErr = (m) => DesktopModal.alert({ title: 'Mail', message: m, type: 'error' });
  const busy = async (el, label, fn) => {
    const old = el ? el.textContent : '';
    if (el) { el.disabled = true; el.textContent = label; }
    try { return await fn(); } finally { if (el) { el.disabled = false; el.textContent = old; } }
  };

  // ---------------------------------------------------------------- shell
  async function load() {
    root.innerHTML = '<div style="padding:2rem;color:var(--text-muted);font-size:.8rem;">Checking mail setup...</div>';
    const r = await api('/status');
    if (!r.success) { root.innerHTML = `<div style="padding:2rem;font-size:.8rem;">${esc(r.error)}</div>`; return; }
    S.st = r.status;
    if (!S.st.installed) {
      const lg = await api('/install/log', undefined, 'GET');
      if (lg.success && lg.state === 'running') return showProgress();
      return renderSetup();
    }
    if (!S.account || !S.st.mailboxes.includes(S.account)) S.account = S.st.mailboxes[0] || '';
    renderShell();
  }

  function renderSetup() {
    const st = S.st;
    let note = '';
    if (!st.root) note = 'This SSH user is not root and has no passwordless sudo. Mail needs root. Connect as root, or allow this user passwordless sudo.';
    else if (st.pm === 'none') note = 'Only apt, dnf and yum systems are supported.';
    root.innerHTML = `
      <div style="max-width:560px;margin:auto;padding:1.5rem;font-size:.8rem;line-height:1.55;">
        <div style="${HD}margin:0 0 .6rem;">Set up mail on this server</div>
        <p style="color:var(--text-secondary);margin:0 0 .8rem;">Installs Postfix, Dovecot and OpenDKIM. Mail stays on your server.</p>
        <div style="border:1px solid var(--border-subtle);border-radius:8px;padding:.7rem .85rem;margin:0 0 .9rem;color:var(--text-secondary);">
          <div style="${HD}margin:0 0 .3rem;">This uses memory on your server</div>
          ShellMan itself is agentless and keeps nothing running on your server. Mail is the exception: Postfix, Dovecot and OpenDKIM must run all the time to receive mail.
          <ul style="margin:.4rem 0 0;padding-left:1.1rem;">
            <li>Idle use is small: about 15 MB measured on a 1 GB server. It grows with mail volume and the number of mail apps connected.</li>
            <li>This server has ${st.mem_total_mb} MB of RAM. On very small servers (512 MB or less) leave mail off, or use a bigger server.</li>
            <li>Mail and attachments use disk space under <code>/var/vmail</code>.</li>
            <li>The Mail window header shows the live RAM use. <b>Stop services</b> in that header frees the memory again, and you can start them any time. While stopped, mail is not received or sent.</li>
          </ul>
        </div>
        <label style="font-weight:600;">Mail host name</label>
        <input id="mHost" ${inp} placeholder="mail.example.com" value="${esc(st.hostname || '')}">
        <p style="color:var(--text-muted);margin:.4rem 0 .8rem;">A name that points to this server's IP with an A record (DNS only, not proxied). It is the name other servers see. Use mail.yourdomain.com.</p>
        <p style="color:var(--text-muted);margin:0 0 .8rem;">Needs: outbound and inbound port 25 open at your provider, and a reverse DNS (PTR) record for the IP. Health check tests this after install.</p>
        ${note ? `<p style="color:var(--sm-signal);margin:0 0 .8rem;">${esc(note)}</p>` : ''}
        <div style="display:flex;gap:.5rem;align-items:center;">${btn('mInstall', 'Install mail', 'btn-primary')}<span id="mInstallMsg" style="color:var(--text-muted);"></span></div>
      </div>`;
    root.querySelector('#mInstall').onclick = async (e) => {
      const hostname = root.querySelector('#mHost').value.trim();
      const ok = await DesktopModal.confirm({ title: 'Install mail', message: `Install Postfix, Dovecot and OpenDKIM on this server and open ports 25, 465, 587 and 993 in UFW if it is active? Host name: ${hostname}`, confirmText: 'Install' });
      if (!ok) return;
      const r = await busy(e.target, 'Starting...', () => api('/install', { hostname }));
      if (!r.success) return alertErr(r.error);
      showProgress();
    };
  }

  // Live install log. The install runs on the server in the background, so closing this window does not stop it.
  function showProgress() {
    root.innerHTML = `
      <div style="flex:1;display:flex;flex-direction:column;padding:1rem;gap:.6rem;min-height:0;font-size:.8rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;">
          <div><span style="${HD}">Installing mail</span><div id="pStep" style="color:var(--text-secondary);margin-top:.15rem;">Starting...</div></div>
          <div id="pBtns"></div>
        </div>
        <div style="height:4px;background:rgba(var(--wash),0.1);border-radius:3px;overflow:hidden;"><div id="pBar" style="height:100%;width:6%;background:var(--sm-accent);transition:width .6s;"></div></div>
        <pre id="pLog" style="flex:1;min-height:0;margin:0;overflow:auto;background:rgba(var(--shade),0.35);padding:.6rem;border-radius:6px;font-family:var(--font-mono);font-size:.68rem;white-space:pre-wrap;word-break:break-all;"></pre>
        <div style="color:var(--text-muted);font-size:.72rem;">This runs on the server. It is safe to close this window. Open Mail again to see progress.</div>
      </div>`;
    const STEPS = 11;
    let stopped = false, fails = 0;
    const tick = async () => {
      if (stopped || !root.querySelector('#pLog')) return;
      const r = await api('/install/log', undefined, 'GET');
      const logEl = root.querySelector('#pLog'); if (!logEl) return;
      if (!r.success) {
        if (++fails > 5) { root.querySelector('#pStep').textContent = 'Lost contact with the server: ' + r.error; return; }
        return setTimeout(tick, 3000);
      }
      fails = 0;
      const atEnd = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
      logEl.textContent = r.log || 'Waiting for output...';
      if (atEnd) logEl.scrollTop = logEl.scrollHeight;
      const n = (r.log.match(/^==> /gm) || []).length;
      root.querySelector('#pBar').style.width = Math.min(97, 6 + n * (90 / STEPS)) + '%';
      if (r.step) root.querySelector('#pStep').textContent = r.step + '...';
      if (r.state === 'running') return setTimeout(tick, 1500);
      stopped = true;
      const btns = root.querySelector('#pBtns');
      if (r.state === 'done') {
        root.querySelector('#pBar').style.width = '100%';
        root.querySelector('#pStep').textContent = 'Install finished.';
        btns.innerHTML = btn('pNext', 'Continue', 'btn-primary');
        btns.querySelector('#pNext').onclick = () => { S.tab = 'domains'; load().then(() => { S.tab = 'domains'; renderShell(); }); };
      } else {
        root.querySelector('#pBar').style.background = 'var(--sm-signal)';
        root.querySelector('#pStep').innerHTML = '<span style="color:var(--sm-signal);">Install failed.</span> The last lines of the log show why.';
        btns.innerHTML = btn('pBack', 'Back');
        btns.querySelector('#pBack').onclick = () => load();
      }
    };
    tick();
  }

  const TABS = [['mail', 'Mail'], ['domains', 'Domains'], ['mailboxes', 'Mailboxes'], ['sending', 'Sending'], ['code', 'Send from code'], ['queue', 'Queue & Logs'], ['delivery', 'Delivery'], ['health', 'Health']];
  function renderShell() {
    const st = S.st;
    const down = [['SMTP', st.run_postfix], ['IMAP', st.run_dovecot], ['DKIM', st.run_opendkim]].filter((x) => !x[1]).map((x) => x[0]);
    root.innerHTML = `
      <div style="height:42px; border-bottom:1px solid var(--border-subtle); background:rgba(var(--shade),0.25); display:flex; align-items:center; justify-content:space-between; padding:0 1rem; flex-shrink:0;">
        <div style="display:flex; align-items:center; gap:0.6rem;">
          <span class="status-dot ${down.length ? 'disconnected' : 'connected'}"></span>
          <span style="font-size:0.82rem; font-weight:700;">${down.length ? 'Stopped: ' + down.join(', ') : 'Mail server running'}</span>
          <span class="badge" style="background:rgba(var(--wash),0.06); font-size:0.7rem;" title="Postfix, Dovecot and OpenDKIM together">${st.ram_mb} MB RAM</span>
        </div>
        <div style="display:flex; align-items:center; gap:0.4rem;">${btn('mRestart', 'Restart services')}${btn('mStop', down.length === 3 ? 'Start services' : 'Stop services')}</div>
      </div>
      <div style="padding:0.4rem 1rem; border-bottom:1px solid var(--border-subtle); background:rgba(var(--shade),0.1); display:flex; flex-wrap:wrap; gap:0.35rem; flex-shrink:0;" id="mTabs">
        ${TABS.map(([k, l]) => `<button class="btn btn-secondary btn-xs mail-tab-btn${S.tab === k ? ' active' : ''}" data-tab="${k}" style="font-size:.72rem;${S.tab === k ? 'font-weight:700;' : ''}">${l}</button>`).join('')}
      </div>
      <div id="mBody" style="flex:1;min-height:0;overflow:hidden;display:flex;"></div>`;
    root.querySelectorAll('#mTabs button').forEach((b) => b.onclick = () => { S.tab = b.dataset.tab; renderShell(); });
    root.querySelector('#mRestart').onclick = async (e) => {
      const r = await busy(e.target, 'Restarting...', () => api('/service', { action: 'restart' }));
      if (!r.success) return alertErr(r.error);
      load();
    };
    root.querySelector('#mStop').onclick = async (e) => {
      const stopping = down.length < 3;
      if (stopping) {
        const ok = await DesktopModal.confirm({ title: 'Stop mail services', message: `Stops Postfix, Dovecot and OpenDKIM and frees about ${st.ram_mb} MB of RAM. While stopped this server cannot receive or send mail, and webmail does not work. Other servers retry delivery for a few days, so mail sent in the meantime is usually not lost. Start the services again any time.`, confirmText: 'Stop' });
        if (!ok) return;
      }
      const r = await busy(e.target, stopping ? 'Stopping...' : 'Starting...', () => api('/service', { action: stopping ? 'stop' : 'start' }));
      if (!r.success) return alertErr(r.error);
      load();
    };
    const body = root.querySelector('#mBody');
    ({ mail: tabMail, domains: tabDomains, mailboxes: tabMailboxes, sending: tabSending, code: tabCode, queue: tabQueue, delivery: tabDelivery, health: tabHealth })[S.tab](body);
  }

  // ---------------------------------------------------------------- web mail
  // ---------------------------------------------------------------- mail
  const btnS = (id, label, cls = 'btn-secondary') => `<button class="btn ${cls} btn-sm" id="${id}">${label}</button>`;
  const inpM = 'class="form-control" style="font-size:.8rem;padding:.4rem .6rem;"';
  const ic = (d, sz = 14, fill) => `<svg width="${sz}" height="${sz}" viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">${d}</svg>`;
  const IC = {
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    sent: '<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>',
    drafts: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    junk: '<polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><path d="M12 8v4M12 16h.01"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
    clip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    down: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/>',
    left: '<path d="M15 18l-6-6 6-6"/>',
    right: '<path d="M9 18l6-6-6-6"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  };
  const fIcon = (n) => { const k = n.toLowerCase(); return IC[k] ? k : (k.includes('sent') ? 'sent' : k.includes('draft') ? 'drafts' : k.includes('spam') ? 'junk' : 'folder'); };
  const emailOf = (a) => { const m = /<([^>]+)>/.exec(a || ''); return m ? m[1] : (a || ''); };
  const initial = (a) => ((nameOf(a) || '?').trim().charAt(0) || '?').toUpperCase();
  const avatar = (a, sz) => `<div style="width:${sz}px;height:${sz}px;border-radius:50%;background:rgba(var(--wash),0.12);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:${Math.round(sz * 0.42)}px;flex-shrink:0;color:var(--text-primary);">${esc(initial(a))}</div>`;
  const fullDate = (s) => { const d = new Date(s); return isNaN(d) ? (s || '') : d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const attUrl = (m, a, inline) => `${base}/web/attachment?account=${encodeURIComponent(S.account)}&mailbox=${encodeURIComponent(S.folder)}&uid=${m.uid}&idx=${a.idx}${inline ? '&inline=1' : ''}`;
  const extOf = (n) => { const p = String(n).split('.'); return p.length > 1 ? p.pop().slice(0, 4).toUpperCase() : 'FILE'; };
  const attKind = (a) => {
    const t = (a.type || '').toLowerCase(), e = extOf(a.name).toLowerCase();
    if (/^image\/(png|jpe?g|gif|webp|bmp|svg\+xml)$/.test(t) || (t === 'application/octet-stream' && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(e))) return 'image';
    if (t === 'application/pdf' || e === 'pdf') return 'pdf';
    if (t.startsWith('text/') || ['application/json', 'application/xml'].includes(t) || ['txt', 'csv', 'md', 'log', 'json', 'xml', 'yml', 'yaml', 'ini', 'conf'].includes(e)) return 'text';
    return '';
  };

  function tabMail(body) {
    if (!S.st.mailboxes.length) {
      body.innerHTML = '<div style="margin:auto;text-align:center;font-size:.8rem;color:var(--text-secondary);padding:2rem;">No mailbox yet. Add a domain, then add a mailbox.<br><br><button class="btn btn-primary btn-xs" id="mGoDom">Add a domain</button></div>';
      body.querySelector('#mGoDom').onclick = () => { S.tab = 'domains'; renderShell(); };
      return;
    }
    body.innerHTML = `
      <style>
        .mrow:hover{background:rgba(var(--wash),0.06)}
        .mfold:hover{background:rgba(var(--wash),0.06)}
        .matt{border:1px solid var(--border-subtle);border-radius:8px;overflow:hidden;width:200px;flex-shrink:0;background:rgba(var(--shade),0.2);}
      </style>
      <div style="width:220px;border-right:1px solid var(--border-subtle);display:flex;flex-direction:column;flex-shrink:0;">
        <div style="padding:.6rem;display:flex;flex-direction:column;gap:.5rem;">
          <select id="mAcct" ${inpM}>${S.st.mailboxes.map((m) => `<option ${m === S.account ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
          <div style="display:flex;gap:.35rem;flex-wrap:wrap;">
            ${btn('mImportMail', 'Import mail')}${btn('mExportMail', 'Export mailbox')}
            <input type="file" id="mImportFile" accept=".zip,.eml" hidden>
          </div>
          <button class="btn btn-primary btn-sm" id="mCompose" style="display:flex;align-items:center;justify-content:center;gap:.4rem;font-size:.8rem;">${ic(IC.pen)} Compose</button>
        </div>
        <div id="mFolders" style="flex:1;overflow:auto;padding:0 .4rem .5rem;"></div>
      </div>
      <div style="width:400px;border-right:1px solid var(--border-subtle);display:flex;flex-direction:column;flex-shrink:0;">
        <div style="padding:.5rem;display:flex;gap:.3rem;border-bottom:1px solid var(--border-subtle);align-items:center;">
          <div style="position:relative;flex:1;"><span style="position:absolute;left:.55rem;top:50%;transform:translateY(-50%);color:var(--text-muted);display:flex;pointer-events:none;">${ic(IC.search, 13)}</span><input id="mSearch" ${inpM.replace('padding:.4rem .6rem', 'padding:.4rem .6rem .4rem 1.9rem')} placeholder="Search mail" value="${esc(S.q)}"></div>
          <button class="btn btn-secondary btn-sm" id="mRefresh" title="Refresh">&#8635;</button>
        </div>
        <div id="mList" style="flex:1;overflow:auto;"></div>
        <div id="mPager" style="padding:.35rem .6rem;border-top:1px solid var(--border-subtle);font-size:.72rem;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center;"></div>
      </div>
      <div id="mReader" style="flex:1;min-width:0;display:flex;flex-direction:column;"></div>`;
    body.querySelector('#mAcct').onchange = (e) => { S.account = e.target.value; S.folder = 'INBOX'; S.page = 0; S.cur = null; S.sel = null; loadFolders(); loadList(); drawReader(); };
    body.querySelector('#mCompose').onclick = () => compose();
    bindMailTransfer(body);
    body.querySelector('#mRefresh').onclick = () => { loadFolders(); loadList(); };
    body.querySelector('#mSearch').onkeydown = (e) => { if (e.key === 'Enter') { S.q = e.target.value.trim(); S.page = 0; loadList(); } };
    drawReader();
    loadFolders();
    loadList();
  }

  function bindMailTransfer(body) {
    const input = body.querySelector('#mImportFile');
    const importButton = body.querySelector('#mImportMail');
    const exportButton = body.querySelector('#mExportMail');
    importButton.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      const { account, folder } = S;
      const target = /\.eml$/i.test(file.name) ? `${folder} in ${account}` : account;
      const confirmed = await DesktopModal.confirm({ title: 'Import mail',
        message: `Import ${file.name} into ${target}? Imported messages are added alongside existing mail. Re-importing creates duplicates.`,
        confirmText: 'Import' });
      if (!confirmed) return;
      const form = new FormData();
      form.set('archive', file);
      form.set('account', account);
      form.set('folder', folder);
      try {
        await busy(importButton, 'Importing...', async () => {
          const response = await fetch(base + '/web/import', { method: 'POST', body: form });
          const result = await response.json();
          if (!result.success) throw new Error(result.error || 'Import failed.');
          if (S.tab === 'mail' && S.account === account) { loadFolders(); loadList(); }
          DesktopModal.alert({ title: 'Import mail', message: `Imported ${result.imported} message(s) into ${account}.`, type: 'success' });
        });
      } catch (error) {
        if (S.tab === 'mail' && S.account === account) { loadFolders(); loadList(); }
        alertErr(error.message || 'Import failed.');
      }
    };
    exportButton.onclick = () => {
      const account = S.account;
      const url = base + '/web/export?' + new URLSearchParams({ account });
      // Let the browser download directly to disk, avoiding a large in-memory Blob.
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener';
      link.click();
    };
  }

  async function loadFolders() {
    const el = root.querySelector('#mFolders'); if (!el) return;
    const r = await api('/web/folders', { account: S.account });
    if (!r.success) { el.innerHTML = `<div style="padding:.5rem;font-size:.75rem;color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
    S.folders = r.folders;
    el.innerHTML = r.folders.map((f) => `<div class="mfold" data-f="${esc(f.name)}" style="padding:.42rem .55rem;border-radius:6px;font-size:.8rem;cursor:pointer;display:flex;align-items:center;gap:.55rem;margin-bottom:1px;${f.name === S.folder ? 'background:rgba(var(--wash),0.12);font-weight:700;' : 'color:var(--text-secondary);'}">${ic(IC[fIcon(f.name)], 15)}<span style="flex:1;">${esc(f.name)}</span>${f.unseen ? `<span class="badge" style="font-size:.7rem;">${f.unseen}</span>` : ''}</div>`).join('') +
      (['trash', 'junk'].includes(S.folder.toLowerCase()) ? '<div style="padding:.5rem;"><button class="btn btn-secondary btn-sm" id="mEmpty" style="font-size:.72rem;">Empty ' + esc(S.folder) + '</button></div>' : '');
    el.querySelectorAll('[data-f]').forEach((d) => d.onclick = () => { S.folder = d.dataset.f; S.page = 0; S.q = ''; S.cur = null; S.sel = null; const s = root.querySelector('#mSearch'); if (s) s.value = ''; loadFolders(); loadList(); drawReader(); });
    const em = el.querySelector('#mEmpty');
    if (em) em.onclick = async () => {
      if (!(await DesktopModal.confirm({ title: 'Empty folder', message: `Delete every message in ${S.folder} for good?`, isDanger: true, confirmText: 'Empty' }))) return;
      const r2 = await api('/web/empty', { account: S.account, mailbox: S.folder });
      if (!r2.success) return alertErr(r2.error);
      loadFolders(); loadList();
    };
  }

  async function loadList() {
    const el = root.querySelector('#mList'); if (!el) return;
    el.innerHTML = '<div style="padding:1rem;font-size:.78rem;color:var(--text-muted);">Loading...</div>';
    const r = await api('/web/messages', { account: S.account, mailbox: S.folder, page: S.page, query: S.q });
    if (!root.querySelector('#mList')) return;
    if (!r.success) { el.innerHTML = `<div style="padding:1rem;font-size:.78rem;color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
    S.msgs = r.messages; S.total = r.total;
    const sent = ['sent', 'drafts'].includes(S.folder.toLowerCase());
    el.innerHTML = r.messages.length ? r.messages.map((m) => {
      const who = sent ? m.to : m.from;
      return `<div class="mrow" data-u="${m.uid}" style="display:flex;gap:.65rem;padding:.8rem .9rem;border-bottom:1px solid var(--border-subtle);cursor:pointer;${S.sel === m.uid ? 'background:rgba(var(--wash),0.1);' : ''}">
        ${avatar(who, 40)}
        <div style="min-width:0;flex:1;">
          <div style="display:flex;justify-content:space-between;gap:.5rem;align-items:center;font-size:.8rem;">
            <span class="mFrom" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${m.seen ? '' : 'font-weight:700;'}">${esc(nameOf(who))}</span>
            <span style="display:flex;align-items:center;gap:.35rem;flex-shrink:0;color:var(--text-muted);font-size:.72rem;">${m.has_att ? ic(IC.clip, 12) : ''}${m.starred ? ic(IC.star, 12, true) : ''}<span>${fmtDate(m.date)}</span><span class="mDot" style="width:8px;height:8px;border-radius:50%;background:var(--sm-accent);${m.seen ? 'visibility:hidden;' : ''}"></span></span>
          </div>
          <div class="mSub" style="font-size:.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px;${m.seen ? 'color:var(--text-secondary);' : 'font-weight:600;'}">${esc(m.subject)}</div>
          <div style="font-size:.75rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px;">${esc(m.snippet || '')}</div>
        </div>
      </div>`;
    }).join('') : `<div style="padding:2.5rem 1rem;text-align:center;font-size:.78rem;color:var(--text-muted);display:flex;flex-direction:column;align-items:center;gap:.6rem;">${ic(IC.mail, 30)}<span>${S.q ? 'Nothing found.' : 'This folder is empty.'}</span></div>`;
    el.querySelectorAll('[data-u]').forEach((d) => d.onclick = () => openMsg(parseInt(d.dataset.u, 10)));
    const per = r.per_page, from = r.total ? S.page * per + 1 : 0, to = Math.min(r.total, (S.page + 1) * per);
    const pg = root.querySelector('#mPager');
    pg.innerHTML = `<span>${from}-${to} of ${r.total}</span><span><button class="btn btn-secondary btn-sm" id="mPrev" ${S.page ? '' : 'disabled'}>&lsaquo;</button> <button class="btn btn-secondary btn-sm" id="mNext" ${to < r.total ? '' : 'disabled'}>&rsaquo;</button></span>`;
    pg.querySelector('#mPrev').onclick = () => { S.page--; loadList(); };
    pg.querySelector('#mNext').onclick = () => { S.page++; loadList(); };
  }

  async function openMsg(uid) {
    S.sel = uid;
    root.querySelectorAll('#mList [data-u]').forEach((d) => d.style.background = parseInt(d.dataset.u, 10) === uid ? 'rgba(var(--wash),0.1)' : '');
    const rd = root.querySelector('#mReader');
    rd.innerHTML = '<div style="padding:1rem;font-size:.78rem;color:var(--text-muted);">Loading...</div>';
    const r = await api('/web/read', { account: S.account, mailbox: S.folder, uid });
    if (!r.success) { rd.innerHTML = `<div style="padding:1rem;font-size:.78rem;color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
    S.cur = r.message;
    const m = S.msgs.find((x) => x.uid === uid); if (m) m.seen = true;
    drawReader();
    loadFolders();
    const row = root.querySelector(`#mList [data-u="${uid}"]`);
    if (row) {
      const f = row.querySelector('.mFrom'), s = row.querySelector('.mSub'), d = row.querySelector('.mDot');
      if (f) f.style.fontWeight = '400';
      if (s) { s.style.fontWeight = '400'; s.style.color = 'var(--text-secondary)'; }
      if (d) d.style.visibility = 'hidden';
    }
  }

  // items: [{ name, size, kind: 'image' | 'pdf' | 'text', url, dl }]
  function openViewer(items, start) {
    let i = Math.max(0, Math.min(start || 0, items.length - 1));
    const back = document.createElement('div');
    back.style.cssText = 'position:absolute;inset:0;background:rgba(0,0,0,.88);display:flex;flex-direction:column;z-index:60;';
    root.appendChild(back);
    const close = () => { document.removeEventListener('keydown', key, true); back.remove(); };
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'ArrowLeft' && items.length > 1) { i = (i - 1 + items.length) % items.length; show(); }
      else if (e.key === 'ArrowRight' && items.length > 1) { i = (i + 1) % items.length; show(); }
    };
    document.addEventListener('keydown', key, true);
    back.onclick = (e) => { if (e.target === back || e.target.dataset.bg) close(); };
    const show = async () => {
      const a = items[i], k = a.kind, url = a.url;
      back.innerHTML = `
        <div style="display:flex;align-items:center;gap:.6rem;padding:.55rem .9rem;background:var(--bg-canvas);border-bottom:1px solid var(--border-subtle);">
          <span style="font-weight:700;font-size:.8rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name)}</span>
          <span style="color:var(--text-muted);font-size:.75rem;flex-shrink:0;">${fmtSize(a.size)}${items.length > 1 ? ` &middot; ${i + 1} of ${items.length}` : ''}</span>
          <span style="flex:1;"></span>
          ${items.length > 1 ? `<button class="btn btn-secondary btn-sm" id="pvPrev" title="Previous">${ic(IC.left)}</button><button class="btn btn-secondary btn-sm" id="pvNext" title="Next">${ic(IC.right)}</button>` : ''}
          <a class="btn btn-secondary btn-sm" href="${a.dl}" ${a.local ? `download="${esc(a.name)}"` : ''} style="display:inline-flex;align-items:center;gap:.3rem;text-decoration:none;">${ic(IC.down, 13)} ${a.local ? 'Save copy' : 'Download'}</a>
          <button class="btn btn-secondary btn-sm" id="pvClose" title="Close (Esc)">${ic(IC.x, 13)}</button>
        </div>
        <div data-bg="1" id="pvBody" style="flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:${k === 'image' ? '1rem' : '0'};overflow:auto;"></div>`;
      const bd = back.querySelector('#pvBody');
      back.querySelector('#pvClose').onclick = close;
      const pv = back.querySelector('#pvPrev'), nx = back.querySelector('#pvNext');
      if (pv) { pv.onclick = () => { i = (i - 1 + items.length) % items.length; show(); }; nx.onclick = () => { i = (i + 1) % items.length; show(); }; }
      if (k === 'image') bd.innerHTML = `<img src="${url}" alt="${esc(a.name)}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:6px;background:#fff;">`;
      else if (k === 'pdf') bd.innerHTML = `<iframe src="${url}" style="width:100%;height:100%;border:0;background:#fff;"></iframe>`;
      else {
        bd.style.alignItems = 'stretch'; bd.style.justifyContent = 'stretch';
        bd.innerHTML = '<div style="margin:auto;color:#fff;font-size:.8rem;">Loading...</div>';
        try {
          const resp = await fetch(url); if (!resp.ok) throw new Error('No preview');
          const t = await resp.text();
          if (items[i] !== a) return;
          bd.innerHTML = `<pre style="margin:0;flex:1;overflow:auto;padding:1rem 1.2rem;background:var(--bg-canvas);font-family:var(--font-mono);font-size:.78rem;white-space:pre-wrap;word-break:break-word;user-select:text;">${esc(t.length > 200000 ? t.slice(0, 200000) + '\n\n[Preview cut. Download the file to see all of it.]' : t)}</pre>`;
        } catch (e) { bd.innerHTML = '<div style="margin:auto;color:#fff;font-size:.8rem;">This file has no preview.</div>'; }
      }
    };
    show();
  }

  function preview(m, startIdx) {
    const list = m.attachments.filter((a) => attKind(a));
    openViewer(list.map((a) => ({ name: a.name, size: a.size, kind: attKind(a), url: attUrl(m, a, true), dl: attUrl(m, a, false) })), list.findIndex((a) => a.idx === startIdx));
  }

  function drawReader(showImages) {
    const rd = root.querySelector('#mReader'); if (!rd) return;
    const m = S.cur;
    if (!m) { rd.innerHTML = `<div style="margin:auto;display:flex;flex-direction:column;align-items:center;gap:.6rem;font-size:.8rem;color:var(--text-muted);">${ic(IC.mail, 34)}<span>Select a message to read it.</span></div>`; return; }
    const others = S.folders.filter((f) => f.name !== S.folder).map((f) => `<option>${esc(f.name)}</option>`).join('');
    const atts = m.attachments.map((a) => {
      const k = attKind(a);
      const top = k === 'image'
        ? `<div data-pv="${a.idx}" style="height:78px;cursor:pointer;background:rgba(var(--wash),0.08);"><img loading="lazy" src="${attUrl(m, a, true)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;"></div>`
        : `<div ${k ? `data-pv="${a.idx}"` : ''} style="height:78px;display:flex;align-items:center;justify-content:center;background:rgba(var(--wash),0.08);${k ? 'cursor:pointer;' : ''}"><span style="font-weight:800;font-size:1.1rem;letter-spacing:.06em;color:var(--text-secondary);">${esc(extOf(a.name))}</span></div>`;
      return `<div class="matt">${top}
        <div style="padding:.45rem .55rem;">
          <div title="${esc(a.name)}" style="font-size:.78rem;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name)}</div>
          <div style="font-size:.7rem;color:var(--text-muted);margin-bottom:.35rem;">${fmtSize(a.size)}</div>
          <div style="display:flex;gap:.3rem;">${k ? `<button class="btn btn-secondary btn-sm" data-pv="${a.idx}" style="display:inline-flex;align-items:center;gap:.25rem;font-size:.7rem;">${ic(IC.eye, 12)} Preview</button>` : ''}<a class="btn btn-secondary btn-sm" href="${attUrl(m, a, false)}" style="display:inline-flex;align-items:center;gap:.25rem;font-size:.7rem;text-decoration:none;">${ic(IC.down, 12)} Download</a></div>
        </div></div>`;
    }).join('');
    rd.innerHTML = `
      <div style="padding:.9rem 1.1rem .7rem;border-bottom:1px solid var(--border-subtle);flex-shrink:0;">
        <div class="selectable" style="font-weight:700;font-size:1.15rem;line-height:1.3;">${esc(m.subject)}</div>
        <div style="display:flex;gap:.7rem;align-items:center;margin-top:.7rem;">
          ${avatar(m.from, 44)}
          <div class="selectable" style="min-width:0;flex:1;">
            <div style="font-size:.8rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><b>${esc(nameOf(m.from))}</b> <span style="color:var(--text-muted);">&lt;${esc(emailOf(m.from))}&gt;</span></div>
            <div style="font-size:.75rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(m.to)}">to ${esc(m.to)}${m.cc ? ` &middot; cc ${esc(m.cc)}` : ''}</div>
          </div>
          <div style="font-size:.75rem;color:var(--text-muted);flex-shrink:0;">${esc(fullDate(m.date))}</div>
        </div>
        <div style="display:flex;gap:.3rem;margin-top:.7rem;flex-wrap:wrap;align-items:center;">
          ${btnS('mReply', 'Reply')}${btnS('mReplyAll', 'Reply all')}${btnS('mFwd', 'Forward')}${btnS('mUnread', 'Mark unread')}${btnS('mStar', 'Star')}${btnS('mDel', 'Delete')}
          <select id="mMove" ${inpM.replace('padding:.4rem', 'width:auto;padding:.3rem')}><option value="">Move to...</option>${others}</select>
        </div>
      </div>
      ${m.attachments.length ? `<div style="padding:.65rem 1.1rem;border-bottom:1px solid var(--border-subtle);flex-shrink:0;"><div style="${HD}margin-bottom:.45rem;display:flex;align-items:center;gap:.35rem;">${ic(IC.clip, 12)} ${m.attachments.length} attachment${m.attachments.length > 1 ? 's' : ''}</div><div style="display:flex;gap:.6rem;overflow-x:auto;padding-bottom:.25rem;">${atts}</div></div>` : ''}
      <div style="flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;">
        ${m.html ? `<div style="padding:.35rem 1.1rem;font-size:.72rem;color:var(--text-muted);flex-shrink:0;">${showImages ? '' : 'Remote images are blocked. <a href="#" id="mImgs">Show them</a>'}</div><iframe id="mFrame" sandbox="" style="width:100%;flex:1;min-height:200px;border:0;background:#fff;"></iframe>`
          : `<pre style="margin:0;padding:1rem 1.2rem;white-space:pre-wrap;word-break:break-word;font-family:var(--font-sans);font-size:.8rem;line-height:1.6;">${esc(m.text)}</pre>`}
      </div>`;
    rd.querySelectorAll('[data-pv]').forEach((el) => el.onclick = () => preview(m, parseInt(el.dataset.pv, 10)));
    const fr = rd.querySelector('#mFrame');
    if (fr) {
      const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:${showImages ? ' https: http:' : ''};`;
      fr.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font-family:sans-serif;font-size:14px;color:#111;margin:12px;word-wrap:break-word}img{max-width:100%;height:auto}</style>${m.html}`;
      const li = rd.querySelector('#mImgs'); if (li) li.onclick = (e) => { e.preventDefault(); drawReader(true); };
    }
    const act = async (action, dest) => {
      const r = await api('/web/flag', { account: S.account, mailbox: S.folder, uids: [m.uid], action, dest });
      if (!r.success) return alertErr(r.error);
      if (action === 'delete' || action === 'move') { S.cur = null; S.sel = null; drawReader(); }
      loadFolders(); loadList();
    };
    rd.querySelector('#mDel').onclick = () => act('delete');
    rd.querySelector('#mUnread').onclick = () => act('unread');
    rd.querySelector('#mStar').onclick = () => act('star');
    rd.querySelector('#mMove').onchange = (e) => { if (e.target.value) act('move', e.target.value); };
    const quote = () => `\n\n\nOn ${m.date}, ${m.from} wrote:\n` + (m.text || '').split('\n').map((l) => '> ' + l).join('\n');
    const re = (s) => /^re:/i.test(s) ? s : 'Re: ' + s;
    rd.querySelector('#mReply').onclick = () => compose({ to: m.reply_to || m.from, subject: re(m.subject), text: quote(), msg: m });
    rd.querySelector('#mReplyAll').onclick = () => compose({ to: m.reply_to || m.from, cc: [m.to, m.cc].filter(Boolean).join(', ').split(',').map((x) => x.trim()).filter((x) => x && !x.includes(S.account)).join(', '), subject: re(m.subject), text: quote(), msg: m });
    rd.querySelector('#mFwd').onclick = () => compose({ subject: /^fwd:/i.test(m.subject) ? m.subject : 'Fwd: ' + m.subject, text: `\n\n---------- Forwarded message ----------\nFrom: ${m.from}\nDate: ${m.date}\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text || ''}` });
  }

  function compose(o = {}) {
    const back = document.createElement('div');
    back.style.cssText = 'position:absolute;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:50;';
    const row = (label, inner, extra = '') => `<div style="display:flex;align-items:center;gap:.6rem;border-bottom:1px solid var(--border-subtle);padding:.1rem 0;${extra}"><span style="width:52px;flex-shrink:0;font-size:.75rem;color:var(--text-muted);">${label}</span><div style="flex:1;min-width:0;display:flex;align-items:center;gap:.4rem;">${inner}</div></div>`;
    const bare = 'class="form-control" style="font-size:.8rem;padding:.4rem .3rem;border:0;background:transparent;box-shadow:none;width:100%;"';
    back.innerHTML = `
      <div style="width:min(680px,94%);max-height:94%;background:var(--bg-canvas);border:1px solid var(--border-subtle);border-radius:10px;display:flex;flex-direction:column;overflow:hidden;">
        <div style="padding:.6rem .9rem;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--border-subtle);">
          <span style="font-weight:700;font-size:.8rem;display:flex;align-items:center;gap:.45rem;">${ic(IC.pen)} ${o.subject ? esc(o.subject) : 'New message'}</span>
          <button class="btn btn-secondary btn-sm" id="cX" title="Close">${ic(IC.x, 13)}</button>
        </div>
        <div style="padding:.2rem .9rem 0;display:flex;flex-direction:column;overflow:auto;">
          ${row('From', `<select id="cFrom" ${bare}>${S.st.mailboxes.map((x) => `<option ${x === S.account ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>`)}
          ${row('To', `<input id="cTo" ${bare} placeholder="name@example.com, comma separated" value="${esc(o.to || '')}"><a href="#" id="cMore" style="font-size:.75rem;white-space:nowrap;">Cc / Bcc</a>`)}
          <div id="cCcRows" style="display:${o.cc ? 'block' : 'none'};">${row('Cc', `<input id="cCc" ${bare} value="${esc(o.cc || '')}">`)}${row('Bcc', `<input id="cBcc" ${bare}>`)}</div>
          ${row('Subject', `<input id="cSub" ${bare} value="${esc(o.subject || '')}">`)}
          <div id="cTb" style="display:flex;gap:.25rem;flex-wrap:wrap;padding:.4rem 0;border-bottom:1px solid var(--border-subtle);">
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="bold" title="Bold (Ctrl+B)" style="min-width:32px;"><b>B</b></button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="italic" title="Italic (Ctrl+I)" style="min-width:32px;"><i>I</i></button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="underline" title="Underline (Ctrl+U)" style="min-width:32px;"><u>U</u></button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="insertUnorderedList" title="Bulleted list">${ic(IC.list, 14)}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="insertOrderedList" title="Numbered list" style="min-width:32px;">1.</button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="quote" title="Quote" style="min-width:32px;">&ldquo;</button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="link" title="Insert link">${ic(IC.link, 14)}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-cmd="removeFormat" title="Clear formatting">Clear</button>
          </div>
          <div id="cEd" contenteditable="true" spellcheck="true" style="min-height:230px;max-height:46vh;overflow:auto;padding:.7rem .15rem;font-size:.8rem;line-height:1.55;outline:none;word-break:break-word;color:var(--text-primary);cursor:text;-webkit-user-select:text;user-select:text;">${esc(o.text || '').replace(/\n/g, '<br>')}</div>
          <div id="cChips" style="display:flex;gap:.4rem;flex-wrap:wrap;padding-bottom:.5rem;"></div>
          <div id="cErr" style="font-size:.78rem;color:var(--sm-signal);padding-bottom:.3rem;"></div>
        </div>
        <div style="padding:.55rem .9rem;border-top:1px solid var(--border-subtle);display:flex;align-items:center;gap:.4rem;">
          <button class="btn btn-secondary btn-sm" id="cAttach" style="display:inline-flex;align-items:center;gap:.3rem;">${ic(IC.clip, 13)} Attach files</button>
          <span id="cSize" style="font-size:.72rem;color:var(--text-muted);"></span>
          <input id="cFiles" type="file" multiple style="display:none;">
          <span style="flex:1;"></span>${btnS('cCancel', 'Cancel')}${btnS('cSend', 'Send', 'btn-primary')}
        </div>
      </div>`;
    root.appendChild(back);
    const q = (s) => back.querySelector(s);
    let files = [];
    let urls = [];
    const draw = () => {
      urls.forEach((u) => URL.revokeObjectURL(u)); urls = files.map((f) => URL.createObjectURL(f));
      q('#cChips').innerHTML = files.map((f, i) => {
        const k = attKind({ type: f.type, name: f.name });
        const top = k === 'image'
          ? `<img src="${urls[i]}" alt="" style="width:100%;height:100%;object-fit:cover;display:block;">`
          : `<span style="font-weight:800;font-size:.8rem;letter-spacing:.06em;color:var(--text-secondary);">${esc(extOf(f.name))}</span>`;
        return `<div style="display:flex;align-items:center;gap:.5rem;border:1px solid var(--border-subtle);border-radius:8px;padding:.3rem .4rem .3rem .3rem;background:rgba(var(--shade),0.2);max-width:240px;">
          <div ${k ? `data-pv="${i}" title="Preview"` : ''} style="width:42px;height:42px;border-radius:6px;overflow:hidden;background:rgba(var(--wash),0.08);display:flex;align-items:center;justify-content:center;flex-shrink:0;${k ? 'cursor:pointer;' : ''}">${top}</div>
          <div style="min-width:0;"><div title="${esc(f.name)}" style="font-size:.75rem;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:140px;">${esc(f.name)}</div><div style="font-size:.7rem;color:var(--text-muted);">${fmtSize(f.size)}${k ? ` &middot; <a href="#" data-pv="${i}">Preview</a>` : ''}</div></div>
          <a href="#" data-rm="${i}" style="display:flex;color:var(--text-muted);" title="Remove">${ic(IC.x, 13)}</a></div>`;
      }).join('');
      q('#cSize').textContent = files.length ? `${files.length} file${files.length > 1 ? 's' : ''}, ${fmtSize(files.reduce((a, f) => a + f.size, 0))}` : '';
      q('#cChips').querySelectorAll('[data-rm]').forEach((a) => a.onclick = (e) => { e.preventDefault(); files.splice(parseInt(a.dataset.rm, 10), 1); draw(); });
      q('#cChips').querySelectorAll('[data-pv]').forEach((a) => a.onclick = (e) => {
        e.preventDefault();
        const idx = [], items = [];
        files.forEach((f, n) => { const k = attKind({ type: f.type, name: f.name }); if (k) { idx.push(n); items.push({ name: f.name, size: f.size, kind: k, url: urls[n], dl: urls[n], local: true }); } });
        openViewer(items, idx.indexOf(parseInt(a.dataset.pv, 10)));
      });
    };
    const add = (list) => { for (const f of list) files.push(f); draw(); };
    const ed0 = q('#cEd');
    ed0.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain')); });
    q('#cTb').onmousedown = (e) => { if (e.target.closest('button')) e.preventDefault(); };
    q('#cTb').onclick = async (e) => {
      const bt = e.target.closest('[data-cmd]'); if (!bt) return;
      const cmd = bt.dataset.cmd;
      ed0.focus();
      if (cmd === 'quote') document.execCommand('formatBlock', false, 'blockquote');
      else if (cmd === 'link') {
        const sel = window.getSelection(), rng = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
        let url = await DesktopModal.prompt({ title: 'Insert link', message: 'Link address:', placeholder: 'https://example.com', confirmText: 'Add' });
        if (!url) return;
        url = url.trim(); if (!/^(https?:|mailto:)/i.test(url)) url = 'https://' + url;
        ed0.focus();
        if (rng) { sel.removeAllRanges(); sel.addRange(rng); }
        if (rng && rng.collapsed) document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(url)}</a>`);
        else document.execCommand('createLink', false, url);
      } else document.execCommand(cmd, false, null);
    };
    q('#cAttach').onclick = () => q('#cFiles').click();
    q('#cFiles').onchange = (e) => { add(e.target.files); e.target.value = ''; };
    back.ondragover = (e) => e.preventDefault();
    back.ondrop = (e) => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) add(e.dataTransfer.files); };
    q('#cMore').onclick = (e) => { e.preventDefault(); q('#cCcRows').style.display = 'block'; e.target.remove(); };
    const closeC = () => { urls.forEach((u) => URL.revokeObjectURL(u)); back.remove(); };
    q('#cX').onclick = q('#cCancel').onclick = closeC;
    q('#cSend').onclick = async (e) => {
      const fd = new FormData();
      fd.append('account', q('#cFrom').value);
      fd.append('to', q('#cTo').value);
      fd.append('cc', q('#cCc').value);
      fd.append('bcc', q('#cBcc').value);
      fd.append('subject', q('#cSub').value);
      const ed = q('#cEd');
      fd.append('text', ed.innerText.replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim());
      if (ed.querySelector('b,strong,i,em,u,ul,ol,li,blockquote,a')) {
        const c = ed.cloneNode(true);
        c.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach((n) => n.remove());
        c.querySelectorAll('*').forEach((n) => {
          [...n.attributes].forEach((at) => { if (/^on/i.test(at.name) || at.name === 'contenteditable') n.removeAttribute(at.name); });
          if (n.tagName === 'A') { if (!/^(https?:|mailto:)/i.test(n.getAttribute('href') || '')) n.removeAttribute('href'); n.setAttribute('target', '_blank'); n.style.color = '#1a73e8'; }
          if (n.tagName === 'BLOCKQUOTE') n.style.cssText = 'margin:0 0 0 .5em;padding-left:.8em;border-left:3px solid #ccc;color:#555';
        });
        fd.append('html', '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#202124">' + c.innerHTML + '</div>');
      }
      if (o.msg) { fd.append('in_reply_to', o.msg.message_id || ''); fd.append('references', o.msg.references || ''); }
      for (const f of files) fd.append('files', f);
      const err = q('#cErr'); err.textContent = '';
      const r = await busy(e.target, 'Sending...', async () => {
        const resp = await fetch(base + '/web/send', { method: 'POST', body: fd });
        try { return await resp.json(); } catch (x) { return { success: false, error: 'Bad response' }; }
      });
      if (!r.success) { err.textContent = r.error; return; }
      closeC();
      if (S.folder.toLowerCase() === 'sent') loadList();
      loadFolders();
    };
  }

  // ---------------------------------------------------------------- domains
  function tabDomains(body) {
    const st = S.st;
    body.innerHTML = `
      <div style="width:300px;border-right:1px solid var(--border-subtle);padding:.6rem;overflow:auto;flex-shrink:0;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.5rem;"><span style="${HD}">Domains</span>${btn('dAdd', 'Add domain', 'btn-primary')}</div>
        ${st.domains.length ? st.domains.map((d) => `<div data-d="${esc(d)}" style="padding:.4rem .5rem;border-radius:6px;font-size:.78rem;cursor:pointer;display:flex;justify-content:space-between;${d === S.domain ? 'background:rgba(var(--wash),0.1);font-weight:600;' : ''}"><span>${esc(d)}</span><span style="color:var(--text-muted);font-size:.7rem;">${st.mailboxes.filter((m) => m.endsWith('@' + d)).length} mailbox</span></div>`).join('') : '<div style="font-size:.76rem;color:var(--text-muted);">No domain yet.</div>'}
        <div style="margin-top:1rem;font-size:.72rem;color:var(--text-muted);"><span class="selectable">Host name: <b>${esc(st.hostname)}</b><br>Server IP: <b>${esc(st.ip || 'unknown')}</b></span></div>
        <div style="display:flex;gap:.35rem;flex-wrap:wrap;margin-top:.7rem;">${btn('dCert', 'Get free TLS certificate')}${btn('dHost', 'Change hostname')}${btn('dPrepHost', 'Prepare TLS for new hostname')}${btn('dForceHost', 'Force change hostname')}</div>
        <div style="font-size:.7rem;color:var(--text-muted);margin-top:.3rem;">Mail apps need a real certificate. Until then the server uses a self-signed one.</div>
      </div>
      <div id="dDetail" style="flex:1;overflow:auto;padding:.8rem;font-size:.78rem;"></div>`;
    body.querySelector('#dAdd').onclick = async () => {
      const d = await DesktopModal.prompt({ title: 'Add domain', message: 'Domain to receive and send mail for, like example.com:', placeholder: 'example.com', confirmText: 'Add' });
      if (!d) return;
      const r = await api('/domains/add', { domain: d });
      if (!r.success) return alertErr(r.error);
      S.domain = d.trim().toLowerCase(); S.dns = null;
      await load();
    };
    body.querySelectorAll('[data-d]').forEach((el) => el.onclick = () => { S.domain = el.dataset.d; S.dns = null; tabDomains(body); });
    body.querySelector('#dCert').onclick = async () => {
      const email = await DesktopModal.prompt({ title: "Let's Encrypt", message: `Email for certificate notices. The host name ${st.hostname} must already point to this server, and port 80 must be open at the cloud firewall. If nginx or Apache is running, it is stopped for a few seconds while the certificate is issued:`, placeholder: 'you@example.com', confirmText: 'Get certificate' });
      if (!email) return;
      const r = await busy(body.querySelector('#dCert'), 'Working...', () => api('/cert', { method: 'standalone', email }));
      if (!r.success) return alertErr(r.error);
      DesktopModal.alert({ title: 'Certificate', message: r.message, type: 'success' });
    };
    const promptNewHostname = () => DesktopModal.prompt({
      title: 'New mail hostname',
      message: 'Keep the current DNS record. Point the new DNS-only hostname at the same VPS before continuing.',
      placeholder: 'mail.example.com', confirmText: 'Continue',
    });
    body.querySelector('#dPrepHost').onclick = async (e) => {
      const additional_hostname = await promptNewHostname();
      if (!additional_hostname) return;
      const email = await DesktopModal.prompt({
        title: 'Prepare TLS for both hostnames',
        message: 'Both names must point to this VPS and allow Let’s Encrypt validation on TCP port 80. If nginx or Apache is using port 80, ShellMan briefly stops it. Your hostname and mailbox settings won’t change. Enter an email for certificate notices:',
        placeholder: 'you@example.com', confirmText: 'Prepare certificate',
      });
      if (!email) return;
      const r = await busy(e.target, 'Preparing TLS...', () =>
        api('/cert', { method: 'standalone', email, additional_hostname, old_hostname: st.hostname }));
      if (!r.success) return alertErr(r.error);
      DesktopModal.alert({ title: 'TLS ready', message: 'The certificate covers both hostnames. You can now use Change hostname.', type: 'success' });
    };
    body.querySelector('#dHost').onclick = async (e) => {
      const hostname = await promptNewHostname();
      if (!hostname) return;
      const request = { hostname, old_hostname: st.hostname };
      const checked = await busy(e.target, 'Checking...', () => api('/hostname/check', request));
      if (!checked.success) return alertErr(checked.error);
      const ok = await DesktopModal.confirm({
        title: 'Change mail hostname?',
        message: 'Change ' + checked.old_hostname + ' to ' + checked.hostname + ' on this VPS? Accounts, passwords, messages, aliases and sending relays stay in place. Keep the old DNS record for existing clients. ShellMan does not change DNS or reverse DNS automatically.',
        confirmText: 'Change hostname',
      });
      if (!ok) return;
      const r = await busy(e.target, 'Changing...', () => api('/hostname', request));
      if (!r.success) return alertErr(r.error);
      S.dns = null;
      await load();
      DesktopModal.alert({
        title: 'Hostname changed',
        message: 'The new hostname is ' + r.hostname + '. Keep ' + r.old_hostname + ' in DNS. Review MX and PTR as needed, then verify send and receive before moving any existing clients.',
        type: 'success',
      });
    };
    body.querySelector('#dForceHost').onclick = async event => {
      const control = event.currentTarget;
      const entered = await DesktopModal.prompt({
        title: 'Force change mail hostname',
        message: 'Use this when you cannot manage the old hostname. Enter a new hostname you control, with DNS-only address records pointing to this VPS.',
        placeholder: 'mail.example.com', confirmText: 'Review DNS changes'
      });
      if (!entered) return;
      const hostname = entered.trim().toLowerCase().replace(/\.$/, '');
      const domains = st.domains.map(domain =>
        `<li><strong>${esc(domain)}</strong> — Replace MX targets pointing to <code>${esc(st.hostname)}</code> with <code>${esc(hostname)}</code>, keeping their priority. Keep unrelated MX targets.</li>`).join('');
      const ok = await DesktopModal.confirm({
        title: 'Review DNS and client changes',
        isDanger: true,
        message: `<p>Mail routed to the old hostname can be delayed or bounce until MX changes propagate. Mail apps using the old hostname can fail to connect or get certificate errors. Existing mailboxes and addresses stay in place.</p>
          <p><strong>New hostname</strong> — Publish DNS-only A and any working AAAA records for <code>${esc(hostname)}</code>. Let’s Encrypt must reach this VPS on TCP 80. ShellMan may briefly stop Nginx or Apache to issue the certificate.</p>
          <p><strong>Receiving domains</strong></p>${domains ? `<ul>${domains}</ul>` : '<p>No domains are configured.</p>'}
          <p><strong>Also check</strong> — Update the VPS PTR if this IP sends directly, and update any SPF mechanisms, autodiscovery records, MTA-STS policies or TLSA records that reference the old hostname. DKIM and DMARC records usually stay as they are. Update SMTP and IMAP settings in mail clients. ShellMan leaves DNS records for you to change.</p>`,
        confirmText: 'Check new hostname'
      });
      if (!ok) return;
      const request = { hostname, old_hostname: st.hostname, force: true };
      const checked = await busy(control, 'Checking…', () => api('/hostname/check', request));
      if (!checked.success) return alertErr(esc(checked.error));
      if (checked.certificate_needed) {
        const email = await DesktopModal.prompt({
          title: 'Prepare TLS for the new hostname',
          message: 'Enter an email for certificate notices. Preparing this certificate keeps the current mail endpoint active until you confirm the cutover.',
          placeholder: 'you@example.com', confirmText: 'Prepare TLS'
        });
        if (!email) return;
        const cert = await busy(control, 'Preparing TLS…', () => api('/cert', {
          method: 'standalone', email, old_hostname: st.hostname, additional_hostname: hostname, force: true
        }));
        if (!cert.success) return alertErr(esc(cert.error));
      }
      const apply = await DesktopModal.confirm({
        title: 'Force hostname cutover?',
        message: `Switch mail TLS and Postfix from <strong>${esc(st.hostname)}</strong> to <strong>${esc(hostname)}</strong> now? Complete the DNS and client changes you reviewed so mail can reach the new hostname.`,
        isDanger: true, confirmText: 'Force change hostname'
      });
      if (!apply) return;
      const result = await busy(control, 'Changing…', () => api('/hostname', request));
      if (!result.success) return alertErr(esc(result.error));
      S.dns = null;
      await load();
      DesktopModal.alert({ title: 'Hostname changed', type: 'success',
        message: `Mail now uses <strong>${esc(result.hostname)}</strong>. Verify the updated MX records and test incoming mail and SMTP/IMAP client connections.` });
    };
    const det = body.querySelector('#dDetail');
    if (!S.domain || !st.domains.includes(S.domain)) { det.innerHTML = '<div style="color:var(--text-muted);">Pick a domain to see the DNS records it needs.</div>'; return; }
    det.innerHTML = '<div style="color:var(--text-muted);">Loading DNS records...</div>';
    (async () => {
      if (!S.dns || S.dns.domain !== S.domain) {
        const r = await api('/domains/dns', { domain: S.domain });
        if (!r.success) { det.innerHTML = `<div style="color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
        S.dns = { domain: S.domain, records: r.records };
      }
      det.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.6rem;gap:.5rem;flex-wrap:wrap;"><span style="${HD}">${esc(S.domain)} DNS records</span>
          <span style="display:flex;gap:.3rem;">${btn('dCf', 'Add to Cloudflare', 'btn-primary')}${btn('dRm', 'Remove domain')}</span></div>
        <div style="color:var(--text-muted);margin-bottom:.6rem;">Add these at your DNS provider. Set the PTR (reverse DNS) of the server IP to ${esc(st.hostname)} in your VPS provider panel.</div>
        <table style="width:100%;border-collapse:collapse;font-size:.74rem;">
          <tr style="text-align:left;color:var(--text-muted);"><th style="padding:.25rem;">Type</th><th>Name</th><th>Value</th><th></th></tr>
          ${S.dns.records.map((r, i) => `<tr style="border-top:1px solid var(--border-subtle);vertical-align:top;"><td style="padding:.35rem .25rem;font-weight:700;">${r.type}</td><td class="selectable" style="font-family:var(--font-mono);word-break:break-all;padding-right:.5rem;">${esc(r.name)}</td><td class="selectable" style="font-family:var(--font-mono);word-break:break-all;padding-right:.5rem;">${r.priority ? r.priority + ' ' : ''}${esc(r.value)}<div style="font-family:var(--font-sans);color:var(--text-muted);margin-top:.15rem;">${esc(r.note)}</div></td><td><button class="btn btn-secondary btn-xs" data-copy="${i}" style="font-size:.68rem;">Copy</button></td></tr>`).join('')}
        </table>`;
      det.querySelectorAll('[data-copy]').forEach((b) => b.onclick = () => { navigator.clipboard.writeText(S.dns.records[b.dataset.copy].value); b.textContent = 'Copied'; setTimeout(() => b.textContent = 'Copy', 1200); });
      det.querySelector('#dCf').onclick = async (e) => {
        const r = await busy(e.target, 'Working...', () => api('/domains/cloudflare', { domain: S.domain }));
        if (!r.success) return alertErr(r.error);
        DesktopModal.showOutput({ title: 'Cloudflare', output: r.results.map((x) => `${x.result.padEnd(8)} ${x.record}${x.error ? '  ' + x.error : ''}`).join('\n'), isSuccess: r.results.every((x) => x.result !== 'failed') });
      };
      det.querySelector('#dRm').onclick = async () => {
        if (!(await DesktopModal.confirm({ title: 'Remove domain', message: `Stop handling mail for ${S.domain}? Its mailboxes, aliases and DKIM key are removed. The mail files on disk are kept.`, isDanger: true, confirmText: 'Remove' }))) return;
        const r = await api('/domains/remove', { domain: S.domain, delete_mail: false });
        if (!r.success) return alertErr(r.error);
        S.domain = ''; S.dns = null; load();
      };
    })();
  }

  // ---------------------------------------------------------------- mailboxes & aliases
  function tabMailboxes(body) {
    const st = S.st;
    body.innerHTML = `
      <div style="flex:1;overflow:auto;padding:.8rem;font-size:.78rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.5rem;"><span style="${HD}">Mailboxes</span>${btn('bAdd', 'Add mailbox', 'btn-primary')}</div>
        ${st.mailboxes.length ? st.mailboxes.map((m) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:.4rem 0;border-top:1px solid var(--border-subtle);"><span>${esc(m)}</span><span style="display:flex;gap:.3rem;"><button class="btn btn-secondary btn-xs" data-open="${esc(m)}">Open</button><button class="btn btn-secondary btn-xs" data-pw="${esc(m)}">Password</button><button class="btn btn-secondary btn-xs" data-del="${esc(m)}">Delete</button></span></div>`).join('') : '<div style="color:var(--text-muted);">No mailbox yet. Add a domain first.</div>'}
        <div style="display:flex;justify-content:space-between;align-items:center;margin:1.2rem 0 .5rem;"><span style="${HD}">Aliases and forwarders</span>${btn('aAdd', 'Add alias')}</div>
        <div style="color:var(--text-muted);margin-bottom:.4rem;">An alias sends mail for one address to other addresses. Use @example.com to catch every address of a domain.</div>
        ${st.aliases.length ? st.aliases.map((a) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:.4rem 0;border-top:1px solid var(--border-subtle);"><span>${esc(a.source)} &rarr; ${esc(a.targets.join(', '))}</span><button class="btn btn-secondary btn-xs" data-adel="${esc(a.source)}">Delete</button></div>`).join('') : '<div style="color:var(--text-muted);">No alias.</div>'}
        <div style="margin-top:1.2rem;padding:.7rem;border:1px solid var(--border-subtle);border-radius:8px;color:var(--text-secondary);line-height:1.6;">
          <span style="${HD}">Use a mail app (phone, Thunderbird)</span><br>
          Incoming: IMAP, server ${esc(st.hostname)}, port 993, SSL/TLS.<br>
          Outgoing: SMTP, server ${esc(st.hostname)}, port 587 (STARTTLS) or 465 (SSL/TLS).<br>
          User name: the full address. Password: the mailbox password.
        </div>
      </div>`;
    body.querySelector('#bAdd').onclick = async () => {
      const addr = await DesktopModal.prompt({ title: 'Add mailbox', message: 'Address, like info@example.com:', placeholder: 'info@' + (st.domains[0] || 'example.com'), confirmText: 'Next' });
      if (!addr) return;
      const pw = await DesktopModal.prompt({ title: 'Mailbox password', message: `Password for ${addr}:`, confirmText: 'Create' });
      if (!pw) return;
      const r = await api('/mailboxes/add', { address: addr, password: pw });
      if (!r.success) return alertErr(r.error);
      S.account = addr.trim().toLowerCase(); load().then(() => { S.tab = 'mailboxes'; renderShell(); });
    };
    body.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => { S.account = b.dataset.open; S.folder = 'INBOX'; S.tab = 'mail'; renderShell(); });
    body.querySelectorAll('[data-pw]').forEach((b) => b.onclick = async () => {
      const pw = await DesktopModal.prompt({ title: 'Change password', message: `New password for ${b.dataset.pw}:`, confirmText: 'Change' });
      if (!pw) return;
      const r = await api('/mailboxes/password', { address: b.dataset.pw, password: pw });
      r.success ? DesktopModal.alert({ title: 'Mail', message: 'Password changed.', type: 'success' }) : alertErr(r.error);
    });
    body.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => {
      if (!(await DesktopModal.confirm({ title: 'Delete mailbox', message: `Delete ${b.dataset.del}? The login is removed. Mail files stay on disk in /var/vmail until you remove them.`, isDanger: true, confirmText: 'Delete' }))) return;
      const r = await api('/mailboxes/delete', { address: b.dataset.del, delete_mail: false });
      if (!r.success) return alertErr(r.error);
      load().then(() => { S.tab = 'mailboxes'; renderShell(); });
    });
    body.querySelector('#aAdd').onclick = async () => {
      const src = await DesktopModal.prompt({ title: 'Add alias', message: 'Alias address (or @example.com for all addresses):', placeholder: 'sales@example.com', confirmText: 'Next' });
      if (!src) return;
      const tg = await DesktopModal.prompt({ title: 'Forward to', message: 'Send mail for ' + src + ' to (comma separated):', placeholder: 'info@example.com, me@gmail.com', confirmText: 'Add' });
      if (!tg) return;
      const r = await api('/aliases/add', { source: src, targets: tg.split(',').map((x) => x.trim()).filter(Boolean) });
      if (!r.success) return alertErr(r.error);
      load().then(() => { S.tab = 'mailboxes'; renderShell(); });
    };
    body.querySelectorAll('[data-adel]').forEach((b) => b.onclick = async () => {
      const r = await api('/aliases/delete', { source: b.dataset.adel });
      if (!r.success) return alertErr(r.error);
      load().then(() => { S.tab = 'mailboxes'; renderShell(); });
    });
  }

  // ---------------------------------------------------------------- queue & logs
  function tabSending(body) {
    // host/port/tls/user are what gets filled in. Everything else is the help text on the right.
    const PRESETS = {
      brevo: {
        name: 'Brevo', host: 'smtp-relay.brevo.com', port: 587, tls: 'starttls', user: '', userHint: 'SMTP login from Brevo',
        where: [
          ['Relay host', 'smtp-relay.brevo.com (filled in for you)'],
          ['Port / Encryption', '587 / STARTTLS (filled in for you)'],
          ['User name', '[[https://app.brevo.com/settings/keys/smtp|Brevo, SMTP &amp; API, SMTP tab]]: the "Login". It looks like 9a1b2c@smtp-brevo.com. It is not your account email.'],
          ['Password', 'Same page, "Generate a new SMTP key". Paste the key. It is not your Brevo account password and not the API v3 key.'],
        ],
        steps: ['Create the free account at [[https://www.brevo.com|brevo.com]].', 'Add your domain under [[https://app.brevo.com/senders/domain/list|Senders, Domains &amp; Dedicated IPs, Domains]]. Add the DKIM and DMARC records it shows to your DNS.', 'Open [[https://app.brevo.com/settings/keys/smtp|SMTP &amp; API, SMTP tab]]. Copy the Login. Click Generate a new SMTP key and copy it.', 'Fill the form here and save.'],
        spf: 'include:spf.brevo.com', note: 'Free plan: 300 mails a day.',
      },
      resend: {
        name: 'Resend', host: 'smtp.resend.com', port: 587, tls: 'starttls', user: 'resend', userHint: 'resend',
        where: [
          ['Relay host', 'smtp.resend.com (filled in for you)'],
          ['Port / Encryption', '587 / STARTTLS (filled in for you)'],
          ['User name', 'The word resend, exactly. Filled in for you.'],
          ['Password', 'An API key from [[https://resend.com/api-keys|resend.com/api-keys]]. It starts with re_ . Create it with "Sending access".'],
        ],
        steps: ['Create the account at [[https://resend.com|resend.com]].', 'Open [[https://resend.com/domains|Domains]], Add Domain. Add the DNS records it shows (DKIM, SPF and a return-path record) at your DNS host.', 'Wait until the domain shows Verified.', 'Open [[https://resend.com/api-keys|API Keys]], Create API Key with Sending access. Copy it once.', 'Fill the form here and save.'],
        spf: '', note: 'Resend adds its own SPF on a send. subdomain, so you do not edit your main SPF. Free plan: 100 mails a day.',
      },
      sendgrid: {
        name: 'SendGrid', host: 'smtp.sendgrid.net', port: 587, tls: 'starttls', user: 'apikey', userHint: 'apikey',
        where: [
          ['Relay host', 'smtp.sendgrid.net (filled in for you)'],
          ['Port / Encryption', '587 / STARTTLS (filled in for you)'],
          ['User name', 'The word apikey, exactly. Filled in for you.'],
          ['Password', 'An API key from [[https://app.sendgrid.com/settings/api_keys|SendGrid, Settings, API Keys]], Create API Key. It starts with SG. Give it Mail Send permission.'],
        ],
        steps: ['Open [[https://app.sendgrid.com/settings/sender_auth|Settings, Sender Authentication]]. Authenticate your domain and add the DNS records it shows.', 'Open [[https://app.sendgrid.com/settings/api_keys|Settings, API Keys]], Create API Key with Mail Send access. Copy it once.', 'Fill the form here and save.'],
        spf: '', note: 'SendGrid adds its own records during domain authentication. Check its current free limits on their pricing page.',
      },
      gmail: {
        name: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: 587, tls: 'starttls', user: '', userHint: 'you@gmail.com',
        where: [
          ['Relay host', 'smtp.gmail.com (filled in for you)'],
          ['Port / Encryption', '587 / STARTTLS (filled in for you)'],
          ['User name', 'Your full Gmail or Google Workspace address, like you@gmail.com.'],
          ['Password', 'A 16 letter App Password. Not your normal Google password.'],
        ],
        steps: ['Turn on 2-Step Verification for the Google account: [[https://myaccount.google.com/signinoptions/twosv|myaccount.google.com, Security, 2-Step Verification]].', 'Open [[https://myaccount.google.com/apppasswords|myaccount.google.com/apppasswords]]. Create an app password named ShellMan. Copy the 16 letters.', 'Fill the form here and save.', 'To send as your own domain address, add it in [[https://mail.google.com/mail/u/0/#settings/accounts|Gmail Settings, Accounts]], "Send mail as" and verify it. Otherwise Gmail rewrites From to your Gmail address.'],
        spf: '', note: 'Best for small use. About 500 mails a day for Gmail, 2000 for Workspace. Gmail may rewrite the From address and override your DKIM.',
      },
      mailgun: {
        name: 'Mailgun', host: 'smtp.mailgun.org', port: 587, tls: 'starttls', user: '', userHint: 'postmaster@mg.yourdomain.com',
        where: [
          ['Relay host', 'smtp.mailgun.org (filled in for you). EU accounts: smtp.eu.mailgun.org.'],
          ['Port / Encryption', '587 / STARTTLS (filled in for you)'],
          ['User name', '[[https://app.mailgun.com/mg/sending/domains|Mailgun, Sending, Domains]], your domain, SMTP credentials. Usually postmaster@your-domain.'],
          ['Password', 'The password of that SMTP credential. Use Reset password there if you lost it.'],
        ],
        steps: ['Add your sending domain in [[https://app.mailgun.com/mg/sending/domains|Mailgun, Sending, Domains]], and add the DNS records it shows.', 'Wait until the domain shows Verified.', 'Open the domain, SMTP credentials. Copy the login. Reset the password and copy it.', 'Fill the form here and save.'],
        spf: 'include:mailgun.org', note: '',
      },
      ses: {
        name: 'Amazon SES', host: '', port: 587, tls: 'starttls', user: '', userHint: 'SMTP username (starts with AKIA)',
        where: [
          ['Relay host', 'email-smtp.REGION.amazonaws.com. Use the region you verified your domain in, like email-smtp.ap-south-1.amazonaws.com.'],
          ['Port / Encryption', '587 / STARTTLS (filled in for you)'],
          ['User name', '[[https://console.aws.amazon.com/ses/home#/smtp|SES console, SMTP settings]], Create SMTP credentials. Copy the SMTP user name.'],
          ['Password', 'The SMTP password shown once at that step. It is not your AWS login and not your normal access key secret.'],
        ],
        steps: ['In [[https://console.aws.amazon.com/ses/home#/identities|SES, Verified identities]], create an identity for your domain. Add the DKIM records to your DNS.', 'Request production access. New accounts are in the sandbox and can only send to verified addresses.', 'Open [[https://console.aws.amazon.com/ses/home#/smtp|SMTP settings]], Create SMTP credentials. Copy the user name and password.', 'Type the regional host above, fill the form and save.'],
        spf: 'include:amazonses.com', note: 'Cheap at volume. Needs the production access step.',
      },
      '': {
        name: 'Custom SMTP provider', host: '', port: 587, tls: 'starttls', user: '', userHint: 'SMTP login',
        where: [
          ['Relay host', 'The SMTP server name from your provider, like smtp.example.com.'],
          ['Port / Encryption', 'Use 587 or 2587 (STARTTLS). Port 465 (SSL/TLS) is not supported. Avoid port 25, it is the one that is blocked.'],
          ['User name', 'The SMTP login in the provider panel.'],
          ['Password', 'The SMTP password or key from the same page.'],
        ],
        steps: ['Find the SMTP or Relay section in your provider panel.', 'Copy host, port, login and password or key.', 'Verify your sending domain there if it asks.'],
        spf: '', note: 'Works with any provider that offers SMTP on a port other than 25.',
      },
    };
    PRESETS.via = {
      name: 'Another one of my servers', host: '', port: 2587, user: '', userHint: '',
      where: [
        ['Server', 'Pick the ShellMan server that is allowed to send on port 25. Save the Sending route. ShellMan sets it up for you over SSH.'],
        ['Port', '2587 is the default. It is only the port between your two servers, it is not the port 25 used to reach the internet.'],
        ['User name / Password', 'None. The other server accepts mail only from this server IP, over TLS.'],
      ],
      steps: ['Add the other server to ShellMan if it is not there yet. It needs working outbound port 25. ShellMan checks this and stops if it is blocked.', 'Pick it on the left and press Save relay. ShellMan installs Postfix there if it is missing, adds a small relay service on the port you chose, and allows only this server IP.', 'Open that port (TCP, default 2587) in the other server cloud firewall or security group for this server IP. ShellMan opens ufw by itself if it is active.', 'Add the relay server IP to your SPF record. The Domains tab, DNS records shows the updated SPF.', 'Set the reverse DNS (PTR) of the relay server IP. Receivers judge your mail by that IP. The Health tab checks it.'],
      spf: '', note: 'Mailboxes, webmail and DKIM signing stay on this server. The other server only forwards outgoing mail. Removing the route here leaves the relay service on the other server, closed to everyone except this IP.',
      dns: 'Because mail leaves from the other server, its IP must be in SPF. The DNS records list adds it for you as ip4:. DKIM stays valid because mail is signed here first.',
    };
    const lab = (t) => `<label style="display:block;font-weight:600;color:var(--text-secondary);margin:.6rem 0 .25rem;">${t}</label>`;
    const sel = 'class="form-control" style="width:100%;font-size:.78rem;padding:.3rem .55rem;"';
    const doms = (S.st && S.st.domains) || [];
    let relays = [];
    body.innerHTML = `<div style="flex:1;overflow:auto;padding:.8rem 1rem;font-size:.78rem;">
      <div style="${HD}">Sending</div>
      <div style="color:var(--text-secondary);line-height:1.55;margin:.4rem 0 .6rem;">Each mail domain can send through its own relay account, because different domains often use different provider accounts. A domain with no relay sends directly from this server on port 25, which many cloud providers block (Azure for Students, Oracle, GCP and others). Receiving is not affected. Mail is still signed with your own DKIM key.</div>
      <div id="rRoutes" style="border:1px solid var(--border-subtle);border-radius:8px;overflow:hidden;"></div>
      <div style="display:flex;gap:1.2rem;flex-wrap:wrap;margin-top:1rem;align-items:flex-start;">
        <div style="flex:1 1 340px;min-width:300px;">
          <div style="${HD}">Set a relay account</div>
          ${lab('Apply to')}
          <div id="rScopes" style="display:flex;flex-direction:column;gap:.3rem;"></div>
          ${lab('Provider')}
          <select id="rPre" ${sel}>
            <option value="">Custom</option><option value="brevo">Brevo</option><option value="resend">Resend</option><option value="sendgrid">SendGrid</option><option value="gmail">Gmail / Google Workspace</option><option value="mailgun">Mailgun</option><option value="ses">Amazon SES</option><option value="via">Another one of my servers (port 25 open there)</option>
          </select>
          <div id="rVia" style="display:none;">
            ${lab('Send through server')}
            <select id="rSrv" ${sel}></select>
            ${lab('Port on that server')}
            <input id="rVport" ${inp} value="2587" autocomplete="off" style="max-width:120px;">
            <div style="color:var(--text-muted);margin-top:.25rem;">Only this server IP is allowed to use it. Not the usual port 25.</div>
          </div>
          <div id="rExt">
          <div style="display:flex;gap:.5rem;">
            <div style="flex:1;">${lab('Relay host')}<input id="rHost" ${inp} placeholder="smtp-relay.brevo.com" autocomplete="off" spellcheck="false"></div>
            <div style="width:90px;">${lab('Port')}<input id="rPort" ${inp} placeholder="587" autocomplete="off"></div>
          </div>
          <div style="color:var(--text-muted);margin-top:.25rem;">Always encrypted with STARTTLS. Use port 587 or 2587.</div>
          ${lab('User name')}
          <input id="rUser" ${inp} autocomplete="off" spellcheck="false">
          ${lab('Password or API key')}
          <input id="rPass" type="password" ${inp} autocomplete="new-password">
          <div style="color:var(--text-muted);margin-top:.3rem;">The password is stored on your server only, in a root-only file, and is never shown again. Tick several domains to give them the same account.</div>
          </div>
          <div style="display:flex;gap:.4rem;margin-top:.9rem;">${btn('rSave', 'Save relay', 'btn-primary')}</div>
        </div>
        <div id="rHelp" style="flex:1 1 340px;min-width:300px;border:1px solid var(--border-subtle);border-radius:8px;padding:.8rem .95rem;color:var(--text-secondary);line-height:1.6;user-select:text;-webkit-user-select:text;cursor:text;"></div>
      </div></div>`;
    const $ = (id) => body.querySelector(id);
    const link = (t) => String(t).replace(/\[\[(https:\/\/[^|\]]+)\|([^\]]+)\]\]/g, (m, u, l) => `<a href="${u}" target="_blank" rel="noopener noreferrer" style="color:var(--sm-accent);text-decoration:underline;">${l}</a>`);
    const help = (key) => {
      const p = PRESETS[key] || PRESETS[''];
      const row = (a, b) => `<div style="display:flex;gap:.6rem;padding:.3rem 0;border-top:1px solid var(--border-subtle);"><span style="width:110px;flex-shrink:0;font-weight:700;color:var(--text-primary);">${a}</span><span>${b}</span></div>`;
      $('#rHelp').innerHTML = `
        <div style="${HD}">${p.name}: what to enter</div>
        <div style="margin-top:.4rem;">${p.where.map((w) => row(w[0], link(w[1]))).join('')}</div>
        <div style="${HD}margin-top:.9rem;">Steps</div>
        <ol style="margin:.35rem 0 0;padding-left:1.2rem;">${p.steps.map((x) => `<li>${link(x)}</li>`).join('')}</ol>
        <div style="${HD}margin-top:.9rem;">DNS</div>
        <div style="margin-top:.3rem;">${p.dns ? p.dns : `Every provider asks you to verify your domain by adding DNS records, usually DKIM.${p.spf ? ` Also add <code>${p.spf}</code> to your SPF record, for example <code>v=spf1 ${p.spf} ~all</code>. Keep only one SPF record.` : ''} Your own DKIM record from the Domains tab stays as it is.`}</div>
        <div style="margin-top:.6rem;color:var(--text-muted);">Using different providers for different domains is fine. Verify each domain with the provider account you give it here.</div>
        ${p.note ? `<div style="margin-top:.6rem;color:var(--text-muted);">${p.note}</div>` : ''}`;
      $('#rUser').placeholder = p.userHint || '';
    };
    let servers = [];
    const mode = (k) => {
      const v = k === 'via';
      $('#rVia').style.display = v ? '' : 'none';
      $('#rExt').style.display = v ? 'none' : '';
      if (v) {
        $('#rSrv').innerHTML = servers.length ? servers.map((x) => `<option value="${x.id}">${esc(x.name)} (${esc(x.host)})</option>`).join('') : '<option value="">No other server in ShellMan</option>';
      }
    };
    const scopeList = () => [...doms.map((d) => [d, d]), ['*', 'All other domains (default)']];
    const renderScopes = (checked) => {
      $('#rScopes').innerHTML = scopeList().map(([v, t]) => `<label style="display:flex;gap:.45rem;align-items:center;cursor:pointer;"><input type="checkbox" class="rSc" value="${esc(v)}" ${checked.includes(v) ? 'checked' : ''}> <span>${esc(t)}</span></label>`).join('');
    };
    const renderRoutes = () => {
      const by = Object.fromEntries(relays.map((r) => [r.scope, r]));
      const row = (scope, title, first) => {
        const r = by[scope];
        const desc = (x) => x.via ? `your server <b>${esc(x.via_name)}</b> (${esc(x.host)}:${x.port})` : `<b>${esc(x.host)}:${x.port}</b> as ${esc(x.user)}`;
        const via = r ? `<span class="status-dot connected"></span> ${desc(r)}`
          : (scope === '*' ? '<span class="status-dot disconnected"></span> <span style="color:var(--text-muted);">Not set</span>'
            : (by['*'] ? `<span class="status-dot connected"></span> <span style="color:var(--text-secondary);">Default relay: ${desc(by['*'])}</span>`
              : '<span class="status-dot disconnected"></span> <span style="color:var(--text-muted);">Directly from this server (port 25)</span>'));
        return `<div style="display:flex;align-items:center;gap:.6rem;padding:.5rem .8rem;${first ? '' : 'border-top:1px solid var(--border-subtle);'}">
          <div style="width:230px;flex-shrink:0;font-weight:700;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(title)}</div>
          <div style="flex:1;min-width:0;">${via}</div>
          <button type="button" class="btn btn-secondary btn-xs rEdit" data-s="${esc(scope)}">${r ? 'Change' : 'Set relay'}</button>
          ${r ? `<button type="button" class="btn btn-danger btn-xs rDel" data-s="${esc(scope)}">Remove</button>` : ''}
        </div>`;
      };
      $('#rRoutes').innerHTML = (doms.length ? doms.map((d, i) => row(d, d, i === 0)).join('') : '<div style="padding:.7rem .8rem;color:var(--text-muted);">Add a mail domain in the Domains tab first, or set a default relay below.</div>') + row('*', 'All other domains (default)', !doms.length);
    };
    const refresh = async () => {
      const r = await api('/relay', undefined, 'GET');
      relays = r.success ? r.relays : [];
      renderRoutes();
    };
    $('#rRoutes').onclick = async (e) => {
      const t = e.target.closest('button'); if (!t) return;
      const sc = t.dataset.s;
      if (t.classList.contains('rEdit')) {
        const r = relays.find((x) => x.scope === sc);
        renderScopes([sc]);
        if (r && r.via) {
          $('#rPre').value = 'via'; help('via'); mode('via');
          $('#rSrv').value = String(r.via); $('#rVport').value = r.port;
          $('#rSave').scrollIntoView({ block: 'center', behavior: 'smooth' });
          return;
        }
        $('#rPre').value = ''; help(''); mode('');
        if (r) {
          $('#rHost').value = r.host; $('#rPort').value = r.port; $('#rUser').value = r.user;
          const k = Object.keys(PRESETS).find((x) => x && PRESETS[x].host === r.host);
          $('#rPre').value = k || ''; help(k || '');
        }
        $('#rPass').value = ''; $('#rPass').focus();
        $('#rPass').scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else if (t.classList.contains('rDel')) {
        const ok = await DesktopModal.confirm({ title: 'Remove relay', message: sc === '*' ? 'Domains without their own relay will send directly from this server (port 25).' : `${sc} will use the default relay if one is set, otherwise it sends directly from this server (port 25).`, confirmText: 'Remove' });
        if (!ok) return;
        const r = await busy(t, 'Removing...', () => api('/relay/remove', { scope: sc }));
        if (!r.success) return alertErr(r.error);
        await refresh();
      }
    };
    help('');
    renderScopes(doms.length === 1 ? [doms[0]] : []);
    renderRoutes();
    $('#rRoutes').innerHTML += '<div style="padding:.6rem .8rem;color:var(--text-muted);">Checking...</div>';
    refresh();
    api('/relay/servers', undefined, 'GET').then((r) => { servers = r.success ? r.servers : []; });
    $('#rPre').onchange = () => {
      const k = $('#rPre').value, p = PRESETS[k];
      help(k); mode(k);
      if (!k || k === 'via') return;
      $('#rHost').value = p.host; $('#rPort').value = p.port;
      if (p.user) $('#rUser').value = p.user; else if (['resend', 'sendgrid'].includes($('#rUser').value)) $('#rUser').value = '';
    };
    $('#rSave').onclick = async (e) => {
      const scopes = [...body.querySelectorAll('.rSc:checked')].map((x) => x.value);
      if (!scopes.length) return alertErr('Tick at least one domain to apply this relay to.');
      if ($('#rPre').value === 'via') {
        if (!$('#rSrv').value) return alertErr('Add the other server to ShellMan first, then pick it here.');
        const sv = servers.find((x) => String(x.id) === $('#rSrv').value);
        const ok = await DesktopModal.confirm({ title: 'Send through another server', message: `ShellMan will connect to ${sv ? sv.name : 'that server'}, install Postfix there if it is missing, and add a relay service that accepts mail only from this server IP. Its existing mail settings are not changed.`, confirmText: 'Set up' });
        if (!ok) return;
        const v = await busy(e.target, 'Setting up the other server...', () => api('/relay/via', { scopes, server_id: Number($('#rSrv').value), port: $('#rVport').value }));
        if (!v.success) return alertErr(v.error);
        await refresh();
        DesktopModal.alert({ title: 'Sending relay', message: v.reachable
          ? `Saved. Mail now leaves through ${v.ip}:${v.port}. Add ip4:${v.ip} to your SPF record (see DNS records), and set the PTR of ${v.ip}.`
          : `Saved, but this server cannot connect to ${v.ip}:${v.port}. Open TCP port ${v.port} in the other server cloud firewall for this server IP, then check the Health tab.`, type: v.reachable ? 'success' : 'warning' });
        return;
      }
      const r = await busy(e.target, 'Saving...', () => api('/relay/set', { scopes, host: $('#rHost').value, port: $('#rPort').value, user: $('#rUser').value, password: $('#rPass').value }));
      if (!r.success) return alertErr(r.error);
      $('#rPass').value = '';
      await refresh();
      DesktopModal.alert({ title: 'Sending relay', message: r.reachable ? 'Saved. The relay is reachable. Queued mail is being retried now.' : 'Saved, but this server cannot connect to the relay host and port. Check them and the provider firewall.', type: r.reachable ? 'success' : 'warning' });
    };
  }

  // ---------------------------------------------------------------- send from code
  function tabCode(body) {
    const H = S.st.hostname || 'mail.example.com';
    const boxes = S.st.mailboxes;
    const LANGS = [['curl', 'curl'], ['python', 'Python'], ['node', 'Node.js'], ['php', 'PHP'], ['go', 'Go'], ['ruby', 'Ruby'], ['java', 'Java'], ['csharp', 'C# / .NET'], ['rust', 'Rust'], ['perl', 'Perl'], ['c', 'C / C++'], ['dart', 'Dart / Flutter'], ['powershell', 'PowerShell'], ['msmtp', 'Shell + cron (msmtp)'], ['swaks', 'swaks (shell)'], ['spring', 'Spring Boot'], ['django', 'Django'], ['laravel', 'Laravel'], ['rails', 'Rails'], ['wordpress', 'WordPress']];
    let lang = 'python', insecure = true, from = boxes[0] || ('you@' + H);
    const EX = {
      java: (U, T, H, ins) => `// Maven: org.eclipse.angus:angus-mail  (Jakarta Mail)
import jakarta.mail.*;
import jakarta.mail.internet.*;
import java.util.Properties;

public class Send {
  public static void main(String[] args) throws Exception {
    Properties p = new Properties();
    p.put("mail.smtp.host", "${H}");
    p.put("mail.smtp.port", "587");
    p.put("mail.smtp.auth", "true");
    p.put("mail.smtp.starttls.enable", "true");
    p.put("mail.smtp.starttls.required", "true");${ins ? `
    p.put("mail.smtp.ssl.trust", "${H}");   // only while the server has a self-signed certificate` : ''}

    Session s = Session.getInstance(p, new Authenticator() {
      protected PasswordAuthentication getPasswordAuthentication() {
        return new PasswordAuthentication("${U}", "YOUR_PASSWORD");
      }
    });

    MimeMessage m = new MimeMessage(s);
    m.setFrom(new InternetAddress("${U}", "Your Name"));
    m.setRecipients(Message.RecipientType.TO, "${T}");
    m.setSubject("Hello from my server");
    m.setContent("<h1>Hello</h1><p>This is <b>bold</b>.</p>", "text/html; charset=utf-8");
    Transport.send(m);
  }
}`,
      spring: (U, T, H, ins) => `# application.properties
spring.mail.host=${H}
spring.mail.port=587
spring.mail.username=${U}
spring.mail.password=YOUR_PASSWORD
spring.mail.properties.mail.smtp.auth=true
spring.mail.properties.mail.smtp.starttls.enable=true
spring.mail.properties.mail.smtp.starttls.required=true${ins ? `
spring.mail.properties.mail.smtp.ssl.trust=${H}` : ''}

// Service code (spring-boot-starter-mail)
@Autowired JavaMailSender sender;

void send() throws Exception {
  MimeMessage m = sender.createMimeMessage();
  MimeMessageHelper h = new MimeMessageHelper(m, true, "UTF-8");   // true = multipart, allows attachments
  h.setFrom("${U}");
  h.setTo("${T}");
  h.setSubject("Hello from my server");
  h.setText("Plain text version", "<h1>Hello</h1><p>This is <b>bold</b>.</p>");
  sender.send(m);
}`,
      csharp: (U, T, H, ins) => `// dotnet add package MailKit
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;

var m = new MimeMessage();
m.From.Add(new MailboxAddress("Your Name", "${U}"));
m.To.Add(MailboxAddress.Parse("${T}"));
m.Subject = "Hello from my server";
var body = new BodyBuilder {
    TextBody = "Plain text version",
    HtmlBody = "<h1>Hello</h1><p>This is <b>bold</b>.</p>"
};
// body.Attachments.Add("file.pdf");
m.Body = body.ToMessageBody();

using var c = new SmtpClient();${ins ? `
c.ServerCertificateValidationCallback = (s, cert, chain, errors) => true;   // only while the server has a self-signed certificate` : ''}
await c.ConnectAsync("${H}", 587, SecureSocketOptions.StartTls);
await c.AuthenticateAsync("${U}", "YOUR_PASSWORD");
await c.SendAsync(m);
await c.DisconnectAsync(true);`,
      rust: (U, T, H, ins) => `// cargo add lettre
use lettre::message::MultiPart;
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{Message, SmtpTransport, Transport};

fn main() {
    let email = Message::builder()
        .from("Your Name <${U}>".parse().unwrap())
        .to("${T}".parse().unwrap())
        .subject("Hello from my server")
        .multipart(MultiPart::alternative_plain_html(
            String::from("Plain text version"),
            String::from("<h1>Hello</h1><p>This is <b>bold</b>.</p>"),
        ))
        .unwrap();

    let tls = TlsParameters::builder("${H}".to_string())${ins ? `
        .dangerous_accept_invalid_certs(true)   // only while the server has a self-signed certificate` : ''}
        .build()
        .unwrap();

    let mailer = SmtpTransport::builder_dangerous("${H}")
        .port(587)
        .tls(Tls::Required(tls))   // STARTTLS
        .credentials(Credentials::new("${U}".to_string(), "YOUR_PASSWORD".to_string()))
        .build();

    mailer.send(&email).unwrap();
}`,
      perl: (U, T, H, ins) => `# cpanm Email::MIME Email::Sender
use strict; use warnings;
use Email::MIME;
use Email::Sender::Simple qw(sendmail);
use Email::Sender::Transport::SMTP;

my $email = Email::MIME->create(
  header_str => [ From => 'Your Name <${U}>', To => '${T}', Subject => 'Hello from my server' ],
  attributes => { content_type => 'multipart/alternative' },
  parts => [
    Email::MIME->create(
      attributes => { content_type => 'text/plain', charset => 'UTF-8', encoding => 'quoted-printable' },
      body_str   => 'Plain text version'),
    Email::MIME->create(
      attributes => { content_type => 'text/html', charset => 'UTF-8', encoding => 'quoted-printable' },
      body_str   => '<h1>Hello</h1><p>This is <b>bold</b>.</p>'),
  ],
);

my $transport = Email::Sender::Transport::SMTP->new(
  host => '${H}', port => 587, ssl => 'starttls',
  sasl_username => '${U}', sasl_password => 'YOUR_PASSWORD',${ins ? `
  ssl_options => { SSL_verify_mode => 0 },   # only while the server has a self-signed certificate` : ''}
);
sendmail($email, { transport => $transport });`,
      powershell: (U, T, H, ins) => `${ins ? `# only while the server has a self-signed certificate
[System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }

` : ''}$pass = ConvertTo-SecureString "YOUR_PASSWORD" -AsPlainText -Force
$cred = New-Object System.Management.Automation.PSCredential("${U}", $pass)

# Send-MailMessage is marked obsolete by Microsoft but still works. For new code use MailKit (see C#).
Send-MailMessage -SmtpServer "${H}" -Port 587 -UseSsl -Credential $cred \`
  -From "Your Name <${U}>" -To "${T}" \`
  -Subject "Hello from my server" \`
  -Body "<h1>Hello</h1><p>This is <b>bold</b>.</p>" -BodyAsHtml \`
  -Encoding UTF8
# -Attachments "C:\\path\\file.pdf"`,
      c: (U, T, H, ins) => String.raw`// gcc send.c -lcurl -o send
#include <stdio.h>
#include <string.h>
#include <curl/curl.h>

static const char *payload =
  "From: Your Name <${U}>\r\n"
  "To: ${T}\r\n"
  "Subject: Hello from my server\r\n"
  "MIME-Version: 1.0\r\n"
  "Content-Type: text/html; charset=utf-8\r\n"
  "\r\n"
  "<h1>Hello</h1><p>This is <b>bold</b>.</p>\r\n";

struct upload { const char *p; size_t left; };

static size_t reader(char *buf, size_t size, size_t n, void *ud) {
  struct upload *u = ud;
  size_t max = size * n;
  if (!max || !u->left) return 0;
  if (u->left < max) max = u->left;
  memcpy(buf, u->p, max);
  u->p += max; u->left -= max;
  return max;
}

int main(void) {
  struct upload u = { payload, strlen(payload) };
  CURL *c = curl_easy_init();
  struct curl_slist *to = curl_slist_append(NULL, "<${T}>");

  curl_easy_setopt(c, CURLOPT_URL, "smtp://${H}:587");
  curl_easy_setopt(c, CURLOPT_USE_SSL, (long)CURLUSESSL_ALL);   /* STARTTLS */${ins ? `
  curl_easy_setopt(c, CURLOPT_SSL_VERIFYPEER, 0L);   /* only while the server has a self-signed certificate */
  curl_easy_setopt(c, CURLOPT_SSL_VERIFYHOST, 0L);` : ''}
  curl_easy_setopt(c, CURLOPT_USERNAME, "${U}");
  curl_easy_setopt(c, CURLOPT_PASSWORD, "YOUR_PASSWORD");
  curl_easy_setopt(c, CURLOPT_MAIL_FROM, "<${U}>");
  curl_easy_setopt(c, CURLOPT_MAIL_RCPT, to);
  curl_easy_setopt(c, CURLOPT_READFUNCTION, reader);
  curl_easy_setopt(c, CURLOPT_READDATA, &u);
  curl_easy_setopt(c, CURLOPT_UPLOAD, 1L);

  CURLcode r = curl_easy_perform(c);
  if (r != CURLE_OK) fprintf(stderr, "send failed: %s\n", curl_easy_strerror(r));

  curl_slist_free_all(to);
  curl_easy_cleanup(c);
  return (int)r;
}`,
      dart: (U, T, H, ins) => `// dart pub add mailer
import 'package:mailer/mailer.dart';
import 'package:mailer/smtp_server.dart';

Future<void> main() async {
  final server = SmtpServer(
    '${H}',
    port: 587,
    username: '${U}',
    password: 'YOUR_PASSWORD',
    ssl: false,            // false + port 587 = STARTTLS${ins ? `
    ignoreBadCertificate: true,   // only while the server has a self-signed certificate` : ''}
  );

  final message = Message()
    ..from = Address('${U}', 'Your Name')
    ..recipients.add('${T}')
    ..subject = 'Hello from my server'
    ..text = 'Plain text version'
    ..html = '<h1>Hello</h1><p>This is <b>bold</b>.</p>';

  await send(message, server);
}`,
      msmtp: (U, T, H, ins) => `# Handy for cron jobs and shell scripts. Install: sudo apt install msmtp
# Put this in ~/.msmtprc and run: chmod 600 ~/.msmtprc
defaults
auth           on
tls            on
tls_starttls   on${ins ? `
tls_certcheck  off      # only while the server has a self-signed certificate` : `
tls_trust_file /etc/ssl/certs/ca-certificates.crt`}

account        shellman
host           ${H}
port           587
from           ${U}
user           ${U}
password       YOUR_PASSWORD

account default : shellman

# Send (plain text):
printf 'To: ${T}\\nFrom: ${U}\\nSubject: Hello from my server\\n\\nHello from cron\\n' | msmtp ${T}`,
      django: (U, T, H, ins) => `# settings.py
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = "${H}"
EMAIL_PORT = 587
EMAIL_USE_TLS = True          # STARTTLS
EMAIL_HOST_USER = "${U}"
EMAIL_HOST_PASSWORD = os.environ["MAIL_PASSWORD"]
DEFAULT_FROM_EMAIL = "${U}"
${ins ? `
# Only while the server has a self-signed certificate: use this backend instead
#   EMAIL_BACKEND = "myapp.mail.UnverifiedBackend"
# myapp/mail.py
#   import ssl
#   from django.core.mail.backends.smtp import EmailBackend
#   class UnverifiedBackend(EmailBackend):
#       @property
#       def ssl_context(self):
#           c = ssl.create_default_context()
#           c.check_hostname = False
#           c.verify_mode = ssl.CERT_NONE
#           return c
` : ''}
# Anywhere in your code
from django.core.mail import EmailMultiAlternatives
m = EmailMultiAlternatives("Hello from my server", "Plain text version", "${U}", ["${T}"])
m.attach_alternative("<h1>Hello</h1><p>This is <b>bold</b>.</p>", "text/html")
# m.attach_file("/path/file.pdf")
m.send()`,
      laravel: (U, T, H, ins) => `# .env
MAIL_MAILER=smtp
MAIL_HOST=${H}
MAIL_PORT=587
MAIL_USERNAME=${U}
MAIL_PASSWORD=YOUR_PASSWORD
MAIL_ENCRYPTION=tls
MAIL_FROM_ADDRESS="${U}"
MAIL_FROM_NAME="Your Name"
${ins ? `
// Only while the server has a self-signed certificate:
// config/mail.php, inside mailers => smtp => [ ... ]
//   'verify_peer' => false,
` : ''}
// Anywhere in your code
use Illuminate\\Support\\Facades\\Mail;

Mail::html('<h1>Hello</h1><p>This is <b>bold</b>.</p>', function ($m) {
    $m->to('${T}')->subject('Hello from my server');
});`,
      rails: (U, T, H, ins) => `# config/environments/production.rb
config.action_mailer.delivery_method = :smtp
config.action_mailer.smtp_settings = {
  address:              "${H}",
  port:                 587,
  user_name:            "${U}",
  password:             ENV["MAIL_PASSWORD"],
  authentication:       :plain,
  enable_starttls_auto: true${ins ? `,
  openssl_verify_mode:  "none"   # only while the server has a self-signed certificate` : ''}
}
config.action_mailer.default_options = { from: "${U}" }

# app/mailers/app_mailer.rb
class AppMailer < ApplicationMailer
  def hello
    mail(to: "${T}", subject: "Hello from my server") do |format|
      format.text { render plain: "Plain text version" }
      format.html { render html: "<h1>Hello</h1><p>This is <b>bold</b>.</p>".html_safe }
    end
  end
end
# AppMailer.hello.deliver_now`,
      wordpress: (U, T, H, ins) => `WordPress needs an SMTP plugin (WP Mail SMTP, FluentSMTP or Post SMTP).
Choose "Other SMTP" / "Generic SMTP" and enter:

  SMTP Host        ${H}
  Encryption       TLS (STARTTLS)
  SMTP Port        587
  Authentication   On
  Username         ${U}
  Password         YOUR_PASSWORD
  From Email       ${U}   (force this From address)
${ins ? `
The server still uses a self-signed certificate, so the plugin may refuse to connect.
Get the free certificate in the Domains tab first, then try again.
` : ''}
Or put it in wp-config.php (WP Mail SMTP reads these constants):

define( 'WPMS_ON', true );
define( 'WPMS_MAILER', 'smtp' );
define( 'WPMS_SMTP_HOST', '${H}' );
define( 'WPMS_SMTP_PORT', 587 );
define( 'WPMS_SSL', 'tls' );
define( 'WPMS_SMTP_AUTH', true );
define( 'WPMS_SMTP_USER', '${U}' );
define( 'WPMS_SMTP_PASS', 'YOUR_PASSWORD' );
define( 'WPMS_MAIL_FROM', '${U}' );`,
    };
    const snip = (l) => {
      const U = from, T = 'someone@example.com';
      if (EX[l]) return EX[l](U, T, H, insecure);
      if (l === 'curl') return `# 1. Write the message (plain text or HTML) to a file
cat > mail.txt <<'EOF'
From: Your Name <${U}>
To: ${T}
Subject: Hello from my server
MIME-Version: 1.0
Content-Type: text/html; charset=utf-8

<h1>Hello</h1>
<p>This is <b>bold</b> and this is <i>italic</i>.</p>
EOF

# 2. Send it (STARTTLS on port 587)
curl --ssl-reqd${insecure ? ' --insecure' : ''} \\
  --url 'smtp://${H}:587' \\
  --user '${U}:YOUR_PASSWORD' \\
  --mail-from '${U}' \\
  --mail-rcpt '${T}' \\
  --upload-file mail.txt`;
      if (l === 'python') return `import smtplib, ssl
from email.message import EmailMessage

msg = EmailMessage()
msg["From"] = "Your Name <${U}>"
msg["To"] = "${T}"
msg["Subject"] = "Hello from my server"
msg.set_content("Plain text version")                       # shown by apps that cannot show HTML
msg.add_alternative("<h1>Hello</h1><p>This is <b>bold</b>.</p>", subtype="html")
# Attachment:
# with open("file.pdf", "rb") as f:
#     msg.add_attachment(f.read(), maintype="application", subtype="pdf", filename="file.pdf")

ctx = ssl.create_default_context()
${insecure ? 'ctx.check_hostname = False\nctx.verify_mode = ssl.CERT_NONE        # only while the server has a self-signed certificate\n' : ''}with smtplib.SMTP("${H}", 587) as s:
    s.starttls(context=ctx)
    s.login("${U}", "YOUR_PASSWORD")
    s.send_message(msg)`;
      if (l === 'node') return `// npm install nodemailer
const nodemailer = require("nodemailer");

const transport = nodemailer.createTransport({
  host: "${H}",
  port: 587,
  secure: false,          // false = STARTTLS on 587
  requireTLS: true,
  auth: { user: "${U}", pass: "YOUR_PASSWORD" },${insecure ? '\n  tls: { rejectUnauthorized: false },   // only while the certificate is self-signed' : ''}
});

transport.sendMail({
  from: '"Your Name" <${U}>',
  to: "${T}",
  subject: "Hello from my server",
  text: "Plain text version",
  html: "<h1>Hello</h1><p>This is <b>bold</b>.</p>",
  // attachments: [{ path: "./file.pdf" }],
}).then(console.log).catch(console.error);`;
      if (l === 'php') return `<?php
// composer require phpmailer/phpmailer
use PHPMailer\\PHPMailer\\PHPMailer;
require 'vendor/autoload.php';

$m = new PHPMailer(true);
$m->isSMTP();
$m->Host       = '${H}';
$m->Port       = 587;
$m->SMTPSecure = PHPMailer::ENCRYPTION_STARTTLS;
$m->SMTPAuth   = true;
$m->Username   = '${U}';
$m->Password   = 'YOUR_PASSWORD';${insecure ? "\n// Only while the certificate is self-signed:\n$m->SMTPOptions = ['ssl' => ['verify_peer' => false, 'verify_peer_name' => false, 'allow_self_signed' => true]];" : ''}

$m->setFrom('${U}', 'Your Name');
$m->addAddress('${T}');
$m->isHTML(true);
$m->Subject = 'Hello from my server';
$m->Body    = '<h1>Hello</h1><p>This is <b>bold</b>.</p>';
$m->AltBody = 'Plain text version';
// $m->addAttachment('file.pdf');
$m->send();`;
      if (l === 'go') return `package main

import (
	"crypto/tls"
	"net/smtp"
	"strings"
)

func main() {
	host := "${H}"
	c, err := smtp.Dial(host + ":587")
	if err != nil { panic(err) }
	defer c.Close()
	if err = c.StartTLS(&tls.Config{ServerName: host, InsecureSkipVerify: ${insecure ? 'true' : 'false'}}); err != nil { panic(err) }
	if err = c.Auth(smtp.PlainAuth("", "${U}", "YOUR_PASSWORD", host)); err != nil { panic(err) }
	c.Mail("${U}")
	c.Rcpt("${T}")
	w, _ := c.Data()
	w.Write([]byte(strings.Join([]string{
		"From: Your Name <${U}>",
		"To: ${T}",
		"Subject: Hello from my server",
		"MIME-Version: 1.0",
		"Content-Type: text/html; charset=utf-8",
		"",
		"<h1>Hello</h1><p>This is <b>bold</b>.</p>",
	}, "\\r\\n")))
	w.Close()
	c.Quit()
}`;
      if (l === 'ruby') return `require "net/smtp"
require "openssl"

msg = <<~MSG
  From: Your Name <${U}>
  To: ${T}
  Subject: Hello from my server
  MIME-Version: 1.0
  Content-Type: text/html; charset=utf-8

  <h1>Hello</h1><p>This is <b>bold</b>.</p>
MSG

smtp = Net::SMTP.new("${H}", 587)
${insecure ? 'ctx = OpenSSL::SSL::SSLContext.new\nctx.verify_mode = OpenSSL::SSL::VERIFY_NONE   # only while the certificate is self-signed\nsmtp.enable_starttls(ctx)' : 'smtp.enable_starttls'}
smtp.start("localhost", "${U}", "YOUR_PASSWORD", :plain) do |s|
  s.send_message(msg, "${U}", "${T}")
end`;
      return `# apt install swaks     (or: yum install swaks)
swaks --server ${H} --port 587 --tls \\
  --auth LOGIN --auth-user '${U}' --auth-password 'YOUR_PASSWORD' \\
  --from '${U}' --to ${T} \\
  --header 'Subject: Hello from my server' \\
  --header 'Content-Type: text/html; charset=utf-8' \\
  --body '<h1>Hello</h1><p>This is <b>bold</b>.</p>'`;
    };
    const cell = (a, b) => `<div style="display:flex;gap:.6rem;padding:.4rem 0;border-top:1px solid var(--border-subtle);"><span style="width:112px;flex-shrink:0;font-weight:700;color:var(--text-primary);">${a}</span><span class="selectable" style="min-width:0;word-break:break-word;">${b}</span></div>`;
    body.innerHTML = `<div style="flex:1;overflow:auto;padding:.9rem 1.1rem;font-size:.8rem;">
      <div style="color:var(--text-secondary);line-height:1.6;margin-bottom:.8rem;">Any program can send mail through your server over <b>SMTP</b>. This is the same login a phone mail app uses. There is no separate API: your code logs in to the server with a mailbox address and password, and the server signs the mail with your DKIM key and delivers it.</div>
      <div style="display:flex;gap:1.2rem;flex-wrap:wrap;align-items:flex-start;">
        <div style="flex:0 0 380px;min-width:300px;">
          <div style="${HD}">Connection settings</div>
          <div style="margin-top:.4rem;">
            ${cell('Server', esc(H))}
            ${cell('Port', '587 with STARTTLS (use this one)<br>465 with SSL/TLS also works')}
            ${cell('User name', 'The full mailbox address')}
            ${cell('Password', 'The mailbox password')}
            ${cell('From address', 'The same mailbox address, so SPF, DKIM and DMARC line up')}
            ${cell('Login type', 'PLAIN or LOGIN, after TLS')}
          </div>
          <div style="${HD}margin-top:1rem;">Fill the examples with</div>
          <select id="kBox" ${inpM} style="margin-top:.35rem;">${boxes.length ? boxes.map((b) => `<option>${esc(b)}</option>`).join('') : '<option value="">No mailbox yet</option>'}</select>
          <label style="display:flex;gap:.5rem;align-items:flex-start;margin-top:.7rem;cursor:pointer;line-height:1.45;"><input type="checkbox" id="kIns" checked style="margin-top:.2rem;"> <span>My server still uses the self-signed certificate. The examples then skip the certificate check. Untick this after you get the free certificate in the Domains tab.</span></label>
          <div style="${HD}margin-top:1rem;">Before it works</div>
          <ol style="margin:.4rem 0 0;padding-left:1.15rem;line-height:1.6;color:var(--text-secondary);">
            <li>If your code runs on another machine, open TCP port 587 (and 465 if you use it) in the cloud firewall of this server.</li>
            <li>Code running on this same server can use <code>127.0.0.1</code> as the server, with the certificate check skipped.</li>
            <li>Send a mail to yourself first and check the Gmail spam folder. A new IP needs warming up, so start with a few mails a day.</li>
          </ol>
        </div>
        <div style="flex:2 1 460px;min-width:320px;">
          <div style="display:flex;gap:.35rem;flex-wrap:wrap;align-items:center;" id="kLangs"></div>
          <div style="position:relative;margin-top:.6rem;">
            <button class="btn btn-secondary btn-sm" id="kCopy" style="position:absolute;right:.5rem;top:.5rem;">Copy</button>
            <pre id="kCode" style="margin:0;padding:.9rem 1rem;padding-right:4.5rem;border:1px solid var(--border-subtle);border-radius:8px;background:rgba(var(--shade),0.3);font-family:var(--font-mono);font-size:.75rem;line-height:1.55;overflow:auto;max-height:560px;white-space:pre;"></pre>
          </div>
          <div style="margin-top:.6rem;color:var(--text-muted);line-height:1.55;">Replace <code>YOUR_PASSWORD</code> and the recipient. HTML mail needs a plain text copy too, as in the Python, Node and PHP examples. Keep the password in an environment variable or secret store, not in the code.</div>
        </div>
      </div></div>`;
    const draw = () => {
      body.querySelector('#kLangs').innerHTML = LANGS.map(([k, t]) => `<button class="btn ${k === lang ? 'btn-primary' : 'btn-secondary'} btn-sm" data-l="${k}">${t}</button>`).join('');
      body.querySelectorAll('[data-l]').forEach((b) => b.onclick = () => { lang = b.dataset.l; draw(); });
      body.querySelector('#kCode').textContent = snip(lang);
    };
    body.querySelector('#kBox').onchange = (e) => { from = e.target.value || from; draw(); };
    body.querySelector('#kIns').onchange = (e) => { insecure = e.target.checked; draw(); };
    body.querySelector('#kCopy').onclick = (e) => {
      navigator.clipboard.writeText(snip(lang)).then(() => { e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = 'Copy'; }, 1200); });
    };
    draw();
  }

  function tabQueue(body) {
    body.innerHTML = `
      <div style="flex:1;overflow:auto;padding:.8rem;font-size:.76rem;display:flex;flex-direction:column;gap:.8rem;">
        <div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.4rem;"><span style="${HD}">Outgoing queue</span><span style="display:flex;gap:.3rem;">${btn('qFlush', 'Retry all now')}${btn('qClear', 'Delete all')}${btn('qReload', 'Refresh')}</span></div><div id="qList" style="color:var(--text-muted);">Loading...</div></div>
        <div style="flex:1;display:flex;flex-direction:column;min-height:200px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.4rem;"><span style="${HD}">Mail log</span><span>${btn('lCopy', 'Copy log')} ${btn('lReload', 'Refresh')}</span></div><pre id="lLog" style="flex:1;margin:0;overflow:auto;background:rgba(var(--shade),0.25);padding:.5rem;border-radius:6px;font-family:var(--font-mono);font-size:.68rem;white-space:pre-wrap;word-break:break-all;">Loading...</pre></div>
      </div>`;
    const loadQ = async () => {
      const r = await api('/queue', undefined, 'GET');
      const el = body.querySelector('#qList'); if (!el) return;
      if (!r.success) { el.textContent = r.error; return; }
      el.innerHTML = r.queue.length ? r.queue.map((q) => `<div style="padding:.4rem 0;border-top:1px solid var(--border-subtle);display:flex;justify-content:space-between;gap:.5rem;"><div class="selectable" style="min-width:0;"><div style="color:var(--text-primary);">${esc(q.sender)} &rarr; ${esc(q.recipients.map((x) => x.to).join(', '))}</div><div style="color:var(--sm-signal);">${esc(q.recipients.map((x) => x.reason).filter(Boolean).join(' | '))}</div><div>${esc(q.id)} - ${fmtSize(q.size || 0)} - ${q.time ? new Date(q.time * 1000).toLocaleString() : ''}</div></div><button class="btn btn-secondary btn-xs" data-q="${esc(q.id)}">Delete</button></div>`).join('') : 'The queue is empty. Every message was handed over.';
      el.querySelectorAll('[data-q]').forEach((b) => b.onclick = async () => { await api('/queue/action', { action: 'delete', id: b.dataset.q }); loadQ(); });
    };
    const copyLog = body.querySelector('#lCopy');
    copyLog.disabled = true;
    copyLog.onclick = async () => {
      const log = body.querySelector('#lLog');
      try {
        await navigator.clipboard.writeText(log.textContent);
      } catch (_) {
        const range = document.createRange();
        range.selectNodeContents(log);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (!document.execCommand('copy')) {
          copyLog.textContent = 'Press Ctrl/Cmd+C';
          return;
        }
        selection.removeAllRanges();
      }
      copyLog.textContent = 'Copied';
      setTimeout(() => { copyLog.textContent = 'Copy log'; }, 1400);
    };
    const loadL = async () => {
      const r = await api('/logs?lines=300', undefined, 'GET');
      const el = body.querySelector('#lLog'); if (!el) return;
      el.textContent = r.success ? (r.log || 'The log is empty.') : r.error;
      copyLog.disabled = !r.success || !r.log;
      el.scrollTop = el.scrollHeight;
    };
    body.querySelector('#qReload').onclick = loadQ;
    body.querySelector('#lReload').onclick = loadL;
    body.querySelector('#qFlush').onclick = async () => { await api('/queue/action', { action: 'flush' }); setTimeout(loadQ, 1500); };
    body.querySelector('#qClear').onclick = async () => {
      if (!(await DesktopModal.confirm({ title: 'Delete queue', message: 'Delete every queued message? They are not sent.', isDanger: true, confirmText: 'Delete all' }))) return;
      await api('/queue/action', { action: 'delete_all' }); loadQ();
    };
    loadQ(); loadL();
  }

  // ---------------------------------------------------------------- message delivery
  function tabDelivery(body) {
    body.innerHTML = `<section class="mail-delivery">
      <form class="mail-delivery-search">
        <label><span class="form-label">Recipient address or Postfix queue ID</span>
          <input type="search" class="form-control" value="${esc(delivery.query)}"
            placeholder="name@example.com or 4AF3901BC2" maxlength="254" required autocomplete="off" spellcheck="false">
        </label>
        <button type="submit" class="btn btn-primary btn-sm">Search delivery</button>
      </form>
      <p class="mail-delivery-scope">Search recent Postfix logs on this server. A delivered result means the receiving server or local transport accepted the message.</p>
      <div id="mailDeliveryResults" aria-busy="false"></div>
    </section>`;
    const form = body.querySelector('form');
    const input = form.querySelector('input');
    form.onsubmit = async event => {
      event.preventDefault();
      const query = input.value.trim();
      if (!query) return;
      const current = ++delivery.generation;
      Object.assign(delivery, { query, report: null, error: '', pending: true });
      paintDelivery();
      try {
        const report = await api('/delivery?q=' + encodeURIComponent(query));
        if (current !== delivery.generation) return;
        if (report.success) delivery.report = report;
        else delivery.error = report.error || 'Could not read the delivery log.';
      } catch (_) {
        if (current === delivery.generation) delivery.error = 'Could not read the delivery log. Try again.';
      } finally {
        if (current === delivery.generation) {
          delivery.pending = false;
          paintDelivery();
        }
      }
    };
    paintDelivery();
  }

  function paintDelivery() {
    const results = root.querySelector('#mailDeliveryResults');
    if (!results) return;
    results.setAttribute('aria-busy', String(delivery.pending));
    if (!delivery.report) {
      results.innerHTML = delivery.pending ? '<p role="status">Searching recent logs…</p>'
        : delivery.error ? `<p role="alert" class="mail-delivery-error">${esc(delivery.error)}</p>` : '';
      return;
    }
    const report = delivery.report;
    const labels = {accepted: 'Accepted into queue', deferred: 'Deferred', delivered: 'Delivered',
      bounced: 'Bounced', rejected: 'Rejected before queueing', discarded: 'Discarded'};
    const label = event => labels[event.state] || event.state;
    const matches = report.items.length < report.matches
      ? `Showing ${report.items.length} of ${report.matches} results`
      : `${report.matches} ${report.matches === 1 ? 'result' : 'results'}`;
    results.innerHTML = `
      <p role="status" class="mail-delivery-scope">${esc(matches)} for <strong>${esc(delivery.query)}</strong>
        · ${esc(report.lines.toLocaleString())} recent log lines checked in ${esc(report.source)}</p>
      ${!report.items.length ? '<p>No matching delivery events in the available log. Check the address or queue ID. Older entries may be outside the retained logs or search limit.</p>' : ''}
      ${report.items.map(item => `
        <article class="mail-delivery-result">
          <header>
            <div><strong>${esc(item.recipient || item.queue_id)}</strong>
              <div class="mail-delivery-scope">${item.queue_id ? `Queue <code>${esc(item.queue_id)}</code>` : 'No queue ID'}
                ${item.sender ? ` · From ${esc(item.sender)}` : ''}</div>
            </div>
            <span class="badge" data-delivery-state="${esc(item.latest.state)}">${esc(label(item.latest))}</span>
          </header>
          ${item.latest.reason ? `<p>${esc(item.latest.reason)}</p>` : ''}
          <ol class="mail-delivery-events">
            ${item.events.map(e => `<li><strong>${esc(label(e))}</strong>
              ${e.time ? `<span class="mail-delivery-scope">${esc(e.time)}</span>` : ''}
              ${e.index !== item.latest.index && e.reason ? `<div>${esc(e.reason)}</div>` : ''}
            </li>`).join('')}
          </ol>
          ${item.event_count > item.events.length ? `<p class="mail-delivery-scope">Showing ${item.events.length} of ${item.event_count} events.</p>` : ''}
          <details><summary>View matching log lines</summary><pre tabindex="0" aria-label="Matching Postfix log lines">${esc(item.events.map(e => e.log).join('\n'))}</pre></details>
        </article>`).join('')}`;
  }

  // ---------------------------------------------------------------- health
  function tabHealth(body) {
    const domains = S.st.domains;
    if (!domains.includes(healthDomain)) healthDomain = domains[0] || '';
    const domain = healthDomain;
    const ports = healthMode === 'ports';
    const key = ports ? '@ports' : domain;
    const report = healthReports.get(key) || {};
    body.innerHTML = `<div style="flex:1;overflow:auto;padding:.8rem;font-size:.78rem;">
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:.6rem;margin-bottom:.6rem;">
        <label for="hMode">Check</label>
        <select id="hMode" class="form-control" style="width:auto;">
          <option value="domain">Domain health</option><option value="ports">Mail ports</option>
        </select>
        ${ports ? '' : domains.length ? `<label for="hDomain">Domain</label><select id="hDomain" class="form-control" style="width:auto;max-width:100%;">
          ${domains.map(d => `<option value="${esc(d)}"${d === domain ? ' selected' : ''}>${esc(d)}</option>`).join('')}
        </select>` : '<span>Server health</span>'}
        ${btn('hRun', report.pending ? 'Checking...' : 'Run checks', 'btn-primary')}
      </div><div role="status" id="hStatus"></div><div id="hOut"></div></div>`;
    const mode = body.querySelector('#hMode');
    mode.value = healthMode;
    mode.onchange = () => { healthMode = mode.value; tabHealth(body); };
    const selector = body.querySelector('#hDomain');
    if (selector) selector.onchange = () => { healthDomain = selector.value; tabHealth(body); };
    const status = body.querySelector('#hStatus');
    const messages = [];
    if (report.checkedAt) messages.push('Last checked ' + report.checkedAt.toLocaleString() + '.');
    if (report.pending) messages.push('Checking...');
    else if (report.error) messages.push(report.error);
    else if (!report.groups) messages.push(ports ? 'Test inbound and outbound mail ports for this VPS.' : domain ? 'Run checks for this domain and its mail server.' : 'Run checks for this mail server.');
    status.textContent = messages.join(' ');
    if (report.groups) {
      const out = body.querySelector('#hOut');
      const col = { pending: 'var(--text-muted)', ok: 'var(--sm-ok)', warn: 'var(--text-secondary)', fail: 'var(--sm-signal)' }, lab = { pending: '…', ok: 'OK', warn: 'CHECK', fail: 'FIX' };
      const item = (c) => `<div style="display:flex;gap:.6rem;padding:.4rem 0;border-top:1px solid var(--border-subtle);"><span style="color:${col[c.status]};font-weight:700;width:46px;flex-shrink:0;">${lab[c.status]}</span><div><div style="font-weight:600;">${esc(c.name)}</div><div class="selectable" style="color:var(--text-secondary);">${esc(c.detail)}</div>${c.status !== 'ok' && c.fix ? `<div class="selectable" style="color:var(--text-muted);margin-top:.15rem;">${esc(c.fix)}</div>` : ''}</div></div>`;
      out.innerHTML = report.groups.map((g) => {
        const bad = g.checks.filter((c) => c.status === 'fail').length;
        const chk = g.checks.filter((c) => c.status === 'warn').length;
        const pending = g.checks.filter(c => c.status === 'pending').length;
        const sum = pending ? `${g.checks.length - pending} / ${g.checks.length} checked` : !g.checks.length ? '' : (bad ? `<span style="color:var(--sm-signal);font-weight:700;">${bad} to fix</span>` : (chk ? `<span style="color:var(--text-secondary);font-weight:700;">${chk} to check</span>` : '<span style="color:var(--sm-ok);font-weight:700;">All OK</span>'));
        return `<div style="margin-bottom:1rem;border:1px solid var(--border-subtle);border-radius:8px;padding:.6rem .8rem;">
          <div style="display:flex;justify-content:space-between;gap:.6rem;align-items:baseline;"><span style="${HD}">${esc(g.title)}</span>${sum}</div>
          <div style="color:var(--text-muted);margin:.2rem 0 .3rem;">${esc(g.sub || '')}</div>
          ${g.checks.map(item).join('')}</div>`;
      }).join('');
    }
    const run = body.querySelector('#hRun');
    run.disabled = !!report.pending;
    run.onclick = async () => {
      if (report.pending) return;
      healthReports.set(key, report);
      report.pending = true;
      report.error = '';
      tabHealth(body);
      const refreshReport = () => {
        const currentBody = root.querySelector('#mBody');
        if (currentBody && S.tab === 'health' && (healthMode === 'ports' ? '@ports' : healthDomain) === key) tabHealth(currentBody);
      };
      try {
        const result = ports ? await api('/health/ports/plan') : await api('/health', domain ? { domain } : {});
        if (!result.success) throw new Error(result.error || 'Health checks failed.');
        report.groups = result.groups;
        if (ports) {
          report.checkedAt = null;
          refreshReport();
          await Promise.all(report.groups.flatMap(group => group.checks.map(async check => {
            try {
              const response = await api(`/health/ports/${group.direction}/${check.port}`, {});
              if (!response.success) throw new Error(response.error || 'Probe unavailable.');
              Object.assign(check, response.check);
            } catch (error) {
              check.status = 'warn';
              check.detail = error.message || 'Probe unavailable.';
            }
            refreshReport();
          })));
        }
        report.checkedAt = new Date();
      } catch (error) {
        report.error = error.message || 'Health checks failed.';
      } finally {
        report.pending = false;
        refreshReport();
      }
    };
  }

  return winObj;
};
