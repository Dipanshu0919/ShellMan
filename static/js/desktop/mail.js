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

  const TABS = [['mail', 'Mail'], ['domains', 'Domains'], ['mailboxes', 'Mailboxes'], ['sending', 'Sending'], ['queue', 'Queue & Logs'], ['health', 'Health']];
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
      <div style="padding:0.4rem 1rem; border-bottom:1px solid var(--border-subtle); background:rgba(var(--shade),0.1); display:flex; gap:0.35rem; flex-shrink:0;" id="mTabs">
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
    ({ mail: tabMail, domains: tabDomains, mailboxes: tabMailboxes, sending: tabSending, queue: tabQueue, health: tabHealth })[S.tab](body);
  }

  // ---------------------------------------------------------------- web mail
  function tabMail(body) {
    if (!S.st.mailboxes.length) {
      body.innerHTML = '<div style="margin:auto;text-align:center;font-size:.8rem;color:var(--text-secondary);padding:2rem;">No mailbox yet. Add a domain, then add a mailbox.<br><br><button class="btn btn-primary btn-xs" id="mGoDom">Add a domain</button></div>';
      body.querySelector('#mGoDom').onclick = () => { S.tab = 'domains'; renderShell(); };
      return;
    }
    body.innerHTML = `
      <div style="width:190px;border-right:1px solid var(--border-subtle);display:flex;flex-direction:column;flex-shrink:0;">
        <div style="padding:.5rem;display:flex;flex-direction:column;gap:.4rem;">
          <select id="mAcct" ${inp}>${S.st.mailboxes.map((m) => `<option ${m === S.account ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
          <button class="btn btn-primary btn-xs" id="mCompose">Compose</button>
        </div>
        <div id="mFolders" style="flex:1;overflow:auto;padding:0 .3rem .5rem;"></div>
      </div>
      <div style="width:340px;border-right:1px solid var(--border-subtle);display:flex;flex-direction:column;flex-shrink:0;">
        <div style="padding:.4rem;display:flex;gap:.3rem;border-bottom:1px solid var(--border-subtle);">
          <input id="mSearch" ${inp} placeholder="Search mail" value="${esc(S.q)}">
          <button class="btn btn-secondary btn-xs" id="mRefresh" title="Refresh">&#8635;</button>
        </div>
        <div id="mList" style="flex:1;overflow:auto;"></div>
        <div id="mPager" style="padding:.3rem .5rem;border-top:1px solid var(--border-subtle);font-size:.7rem;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center;"></div>
      </div>
      <div id="mReader" style="flex:1;min-width:0;display:flex;flex-direction:column;"></div>`;
    body.querySelector('#mAcct').onchange = (e) => { S.account = e.target.value; S.folder = 'INBOX'; S.page = 0; S.cur = null; S.sel = null; loadFolders(); loadList(); drawReader(); };
    body.querySelector('#mCompose').onclick = () => compose();
    body.querySelector('#mRefresh').onclick = () => { loadFolders(); loadList(); };
    body.querySelector('#mSearch').onkeydown = (e) => { if (e.key === 'Enter') { S.q = e.target.value.trim(); S.page = 0; loadList(); } };
    drawReader();
    loadFolders();
    loadList();
  }

  async function loadFolders() {
    const el = root.querySelector('#mFolders'); if (!el) return;
    const r = await api('/web/folders', { account: S.account });
    if (!r.success) { el.innerHTML = `<div style="padding:.5rem;font-size:.72rem;color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
    S.folders = r.folders;
    el.innerHTML = r.folders.map((f) => `<div data-f="${esc(f.name)}" style="padding:.35rem .5rem;border-radius:6px;font-size:.78rem;cursor:pointer;display:flex;justify-content:space-between;${f.name === S.folder ? 'background:rgba(var(--wash),0.1);font-weight:600;' : ''}"><span>${esc(f.name)}</span>${f.unseen ? `<span style="color:var(--text-muted);">${f.unseen}</span>` : ''}</div>`).join('') +
      (['trash', 'junk'].includes(S.folder.toLowerCase()) ? '<div style="padding:.5rem;"><button class="btn btn-secondary btn-xs" id="mEmpty" style="font-size:.7rem;">Empty ' + esc(S.folder) + '</button></div>' : '');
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
    el.innerHTML = '<div style="padding:1rem;font-size:.75rem;color:var(--text-muted);">Loading...</div>';
    const r = await api('/web/messages', { account: S.account, mailbox: S.folder, page: S.page, query: S.q });
    if (!root.querySelector('#mList')) return;
    if (!r.success) { el.innerHTML = `<div style="padding:1rem;font-size:.75rem;color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
    S.msgs = r.messages; S.total = r.total;
    const sent = ['sent', 'drafts'].includes(S.folder.toLowerCase());
    el.innerHTML = r.messages.length ? r.messages.map((m) => `
      <div data-u="${m.uid}" style="padding:.45rem .6rem;border-bottom:1px solid var(--border-subtle);cursor:pointer;${S.sel === m.uid ? 'background:rgba(var(--wash),0.1);' : ''}">
        <div style="display:flex;justify-content:space-between;gap:.5rem;font-size:.78rem;${m.seen ? '' : 'font-weight:700;'}"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${m.starred ? '&#9733; ' : ''}${esc(nameOf(sent ? m.to : m.from))}</span><span style="color:var(--text-muted);flex-shrink:0;font-size:.7rem;">${fmtDate(m.date)}</span></div>
        <div style="font-size:.74rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${m.seen ? 'color:var(--text-secondary);' : 'font-weight:600;'}">${esc(m.subject)}</div>
      </div>`).join('') : `<div style="padding:1.5rem;text-align:center;font-size:.75rem;color:var(--text-muted);">${S.q ? 'Nothing found.' : 'This folder is empty.'}</div>`;
    el.querySelectorAll('[data-u]').forEach((d) => d.onclick = () => openMsg(parseInt(d.dataset.u, 10)));
    const per = r.per_page, from = r.total ? S.page * per + 1 : 0, to = Math.min(r.total, (S.page + 1) * per);
    const pg = root.querySelector('#mPager');
    pg.innerHTML = `<span>${from}-${to} of ${r.total}</span><span><button class="btn btn-secondary btn-xs" id="mPrev" ${S.page ? '' : 'disabled'}>&lsaquo;</button> <button class="btn btn-secondary btn-xs" id="mNext" ${to < r.total ? '' : 'disabled'}>&rsaquo;</button></span>`;
    pg.querySelector('#mPrev').onclick = () => { S.page--; loadList(); };
    pg.querySelector('#mNext').onclick = () => { S.page++; loadList(); };
  }

  async function openMsg(uid) {
    S.sel = uid;
    root.querySelectorAll('#mList [data-u]').forEach((d) => d.style.background = parseInt(d.dataset.u, 10) === uid ? 'rgba(var(--wash),0.1)' : '');
    const rd = root.querySelector('#mReader');
    rd.innerHTML = '<div style="padding:1rem;font-size:.75rem;color:var(--text-muted);">Loading...</div>';
    const r = await api('/web/read', { account: S.account, mailbox: S.folder, uid });
    if (!r.success) { rd.innerHTML = `<div style="padding:1rem;font-size:.75rem;color:var(--sm-signal);">${esc(r.error)}</div>`; return; }
    S.cur = r.message;
    const m = S.msgs.find((x) => x.uid === uid); if (m) m.seen = true;
    drawReader();
    loadFolders();
    const row = root.querySelector(`#mList [data-u="${uid}"]`);
    if (row) row.firstElementChild.style.fontWeight = '400';
  }

  function drawReader(showImages) {
    const rd = root.querySelector('#mReader'); if (!rd) return;
    const m = S.cur;
    if (!m) { rd.innerHTML = '<div style="margin:auto;font-size:.78rem;color:var(--text-muted);">Select a message to read it.</div>'; return; }
    const others = S.folders.filter((f) => f.name !== S.folder).map((f) => `<option>${esc(f.name)}</option>`).join('');
    rd.innerHTML = `
      <div style="padding:.5rem .8rem;border-bottom:1px solid var(--border-subtle);flex-shrink:0;">
        <div style="font-weight:700;font-size:.9rem;margin-bottom:.3rem;">${esc(m.subject)}</div>
        <div style="font-size:.74rem;color:var(--text-secondary);line-height:1.5;">
          <div><b>From</b> ${esc(m.from)}</div><div><b>To</b> ${esc(m.to)}</div>${m.cc ? `<div><b>Cc</b> ${esc(m.cc)}</div>` : ''}<div><b>Date</b> ${esc(m.date)}</div>
        </div>
        <div style="display:flex;gap:.3rem;margin-top:.5rem;flex-wrap:wrap;align-items:center;">
          ${btn('mReply', 'Reply')}${btn('mReplyAll', 'Reply all')}${btn('mFwd', 'Forward')}${btn('mUnread', 'Mark unread')}${btn('mStar', 'Star')}${btn('mDel', 'Delete')}
          <select id="mMove" ${inp.replace('padding:.3rem', 'width:auto;padding:.2rem')}><option value="">Move to...</option>${others}</select>
        </div>
      </div>
      <div style="flex:1;min-height:0;overflow:auto;">
        ${m.html ? `<div style="padding:.3rem .8rem;font-size:.7rem;color:var(--text-muted);">${showImages ? '' : 'Remote images are blocked. <a href="#" id="mImgs">Show them</a>'}</div><iframe id="mFrame" sandbox="" style="width:100%;height:calc(100% - 28px);border:0;background:#fff;"></iframe>`
          : `<pre style="margin:0;padding:.8rem;white-space:pre-wrap;word-break:break-word;font-family:var(--font-sans);font-size:.8rem;">${esc(m.text)}</pre>`}
        ${m.attachments.length ? `<div style="padding:.5rem .8rem;border-top:1px solid var(--border-subtle);font-size:.74rem;">${m.attachments.map((a) => `<a href="${base}/web/attachment?account=${encodeURIComponent(S.account)}&mailbox=${encodeURIComponent(S.folder)}&uid=${m.uid}&idx=${a.idx}" style="margin-right:.8rem;">${esc(a.name)} (${fmtSize(a.size)})</a>`).join('')}</div>` : ''}
      </div>`;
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
    back.innerHTML = `
      <div style="width:min(640px,94%);max-height:94%;background:var(--bg-canvas);border:1px solid var(--border-subtle);border-radius:10px;display:flex;flex-direction:column;overflow:hidden;">
        <div style="padding:.5rem .8rem;font-weight:700;font-size:.85rem;border-bottom:1px solid var(--border-subtle);">New message</div>
        <div style="padding:.6rem .8rem;display:flex;flex-direction:column;gap:.4rem;overflow:auto;">
          <select id="cFrom" ${inp}>${S.st.mailboxes.map((x) => `<option ${x === S.account ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
          <input id="cTo" ${inp} placeholder="To (comma separated)" value="${esc(o.to || '')}">
          <input id="cCc" ${inp} placeholder="Cc" value="${esc(o.cc || '')}">
          <input id="cBcc" ${inp} placeholder="Bcc">
          <input id="cSub" ${inp} placeholder="Subject" value="${esc(o.subject || '')}">
          <textarea id="cText" ${inp} rows="12" style="font-size:.8rem;font-family:var(--font-sans);resize:vertical;">${esc(o.text || '')}</textarea>
          <input id="cFiles" type="file" multiple style="font-size:.74rem;">
          <div id="cErr" style="font-size:.74rem;color:var(--sm-signal);"></div>
        </div>
        <div style="padding:.5rem .8rem;border-top:1px solid var(--border-subtle);display:flex;justify-content:flex-end;gap:.4rem;">${btn('cCancel', 'Cancel')}${btn('cSend', 'Send', 'btn-primary')}</div>
      </div>`;
    root.appendChild(back);
    back.querySelector('#cCancel').onclick = () => back.remove();
    back.querySelector('#cSend').onclick = async (e) => {
      const fd = new FormData();
      fd.append('account', back.querySelector('#cFrom').value);
      fd.append('to', back.querySelector('#cTo').value);
      fd.append('cc', back.querySelector('#cCc').value);
      fd.append('bcc', back.querySelector('#cBcc').value);
      fd.append('subject', back.querySelector('#cSub').value);
      fd.append('text', back.querySelector('#cText').value);
      if (o.msg) { fd.append('in_reply_to', o.msg.message_id || ''); fd.append('references', o.msg.references || ''); }
      for (const f of back.querySelector('#cFiles').files) fd.append('files', f);
      const err = back.querySelector('#cErr'); err.textContent = '';
      const r = await busy(e.target, 'Sending...', async () => {
        const resp = await fetch(base + '/web/send', { method: 'POST', body: fd });
        try { return await resp.json(); } catch (x) { return { success: false, error: 'Bad response' }; }
      });
      if (!r.success) { err.textContent = r.error; return; }
      back.remove();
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
        <div style="margin-top:1rem;font-size:.72rem;color:var(--text-muted);">Host name: <b>${esc(st.hostname)}</b><br>Server IP: <b>${esc(st.ip || 'unknown')}</b></div>
        <div style="margin-top:.7rem;">${btn('dCert', 'Get free TLS certificate')}</div>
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
          ${S.dns.records.map((r, i) => `<tr style="border-top:1px solid var(--border-subtle);vertical-align:top;"><td style="padding:.35rem .25rem;font-weight:700;">${r.type}</td><td style="font-family:var(--font-mono);word-break:break-all;padding-right:.5rem;">${esc(r.name)}</td><td style="font-family:var(--font-mono);word-break:break-all;padding-right:.5rem;">${r.priority ? r.priority + ' ' : ''}${esc(r.value)}<div style="font-family:var(--font-sans);color:var(--text-muted);margin-top:.15rem;">${esc(r.note)}</div></td><td><button class="btn btn-secondary btn-xs" data-copy="${i}" style="font-size:.68rem;">Copy</button></td></tr>`).join('')}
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
      <div style="color:var(--text-secondary);line-height:1.55;max-width:900px;margin:.4rem 0 .6rem;">Each mail domain can send through its own relay account, because different domains often use different provider accounts. A domain with no relay sends directly from this server on port 25, which many cloud providers block (Azure for Students, Oracle, GCP and others). Receiving is not affected. Mail is still signed with your own DKIM key.</div>
      <div id="rRoutes" style="border:1px solid var(--border-subtle);border-radius:8px;overflow:hidden;max-width:900px;"></div>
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

  function tabQueue(body) {
    body.innerHTML = `
      <div style="flex:1;overflow:auto;padding:.8rem;font-size:.76rem;display:flex;flex-direction:column;gap:.8rem;">
        <div><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.4rem;"><span style="${HD}">Outgoing queue</span><span style="display:flex;gap:.3rem;">${btn('qFlush', 'Retry all now')}${btn('qClear', 'Delete all')}${btn('qReload', 'Refresh')}</span></div><div id="qList" style="color:var(--text-muted);">Loading...</div></div>
        <div style="flex:1;display:flex;flex-direction:column;min-height:200px;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.4rem;"><span style="${HD}">Mail log</span>${btn('lReload', 'Refresh')}</div><pre id="lLog" style="flex:1;margin:0;overflow:auto;background:rgba(var(--shade),0.25);padding:.5rem;border-radius:6px;font-family:var(--font-mono);font-size:.68rem;white-space:pre-wrap;word-break:break-all;">Loading...</pre></div>
      </div>`;
    const loadQ = async () => {
      const r = await api('/queue', undefined, 'GET');
      const el = body.querySelector('#qList'); if (!el) return;
      if (!r.success) { el.textContent = r.error; return; }
      el.innerHTML = r.queue.length ? r.queue.map((q) => `<div style="padding:.4rem 0;border-top:1px solid var(--border-subtle);display:flex;justify-content:space-between;gap:.5rem;"><div style="min-width:0;"><div style="color:var(--text-primary);">${esc(q.sender)} &rarr; ${esc(q.recipients.map((x) => x.to).join(', '))}</div><div style="color:var(--sm-signal);">${esc(q.recipients.map((x) => x.reason).filter(Boolean).join(' | '))}</div><div>${esc(q.id)} - ${fmtSize(q.size || 0)} - ${q.time ? new Date(q.time * 1000).toLocaleString() : ''}</div></div><button class="btn btn-secondary btn-xs" data-q="${esc(q.id)}">Delete</button></div>`).join('') : 'The queue is empty. Every message was handed over.';
      el.querySelectorAll('[data-q]').forEach((b) => b.onclick = async () => { await api('/queue/action', { action: 'delete', id: b.dataset.q }); loadQ(); });
    };
    const loadL = async () => {
      const r = await api('/logs?lines=300', undefined, 'GET');
      const el = body.querySelector('#lLog'); if (!el) return;
      el.textContent = r.success ? (r.log || 'The log is empty.') : r.error;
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

  // ---------------------------------------------------------------- health
  function tabHealth(body) {
    body.innerHTML = `<div style="flex:1;overflow:auto;padding:.8rem;font-size:.78rem;"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.6rem;"><span style="${HD}">Can this server send and receive mail?</span>${btn('hRun', 'Run checks', 'btn-primary')}</div><div id="hOut" style="color:var(--text-muted);">Press Run checks. It tests the server, then each domain separately: its sending route (relay or direct) and its DNS records. Reverse DNS and blocklists are checked only when a domain sends directly.</div></div>`;
    const run = async (e) => {
      const out = body.querySelector('#hOut'); out.textContent = 'Checking...';
      const r = await busy(e && e.target, 'Checking...', () => api('/health', {}));
      if (!r.success) { out.textContent = r.error; return; }
      const col = { ok: 'var(--sm-ok)', warn: 'var(--text-secondary)', fail: 'var(--sm-signal)' }, lab = { ok: 'OK', warn: 'CHECK', fail: 'FIX' };
      const item = (c) => `<div style="display:flex;gap:.6rem;padding:.4rem 0;border-top:1px solid var(--border-subtle);"><span style="color:${col[c.status]};font-weight:700;width:46px;flex-shrink:0;">${lab[c.status]}</span><div><div style="font-weight:600;">${esc(c.name)}</div><div style="color:var(--text-secondary);">${esc(c.detail)}</div>${c.status !== 'ok' && c.fix ? `<div style="color:var(--text-muted);margin-top:.15rem;">${esc(c.fix)}</div>` : ''}</div></div>`;
      out.style.color = '';
      out.innerHTML = r.groups.map((g) => {
        const bad = g.checks.filter((c) => c.status === 'fail').length;
        const chk = g.checks.filter((c) => c.status === 'warn').length;
        const sum = !g.checks.length ? '' : (bad ? `<span style="color:var(--sm-signal);font-weight:700;">${bad} to fix</span>` : (chk ? `<span style="color:var(--text-secondary);font-weight:700;">${chk} to check</span>` : '<span style="color:var(--sm-ok);font-weight:700;">All OK</span>'));
        return `<div style="margin-bottom:1rem;border:1px solid var(--border-subtle);border-radius:8px;padding:.6rem .8rem;">
          <div style="display:flex;justify-content:space-between;gap:.6rem;align-items:baseline;"><span style="${HD}">${esc(g.title)}</span>${sum}</div>
          <div style="color:var(--text-muted);margin:.2rem 0 .3rem;">${esc(g.sub || '')}</div>
          ${g.checks.map(item).join('')}</div>`;
      }).join('');
    };
    body.querySelector('#hRun').onclick = run;
  }

  return winObj;
};
