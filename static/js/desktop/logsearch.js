/* Log Search: search several log files and systemd units with text or a regular expression, and follow them live. */
DesktopAppsController.prototype.launchLogSearch = function (params = {}) {
  const { esc, api, toast, pollJob, cache } = window.SMUI;
  const self = this;
  const base = `/api/servers/${this.serverId}/logsearch`;
  let tail = null;      // the live view; stopped when the window closes so nothing keeps running on the server
  WindowManager.createWindow({
    appId: 'logsearch', multiInstance: false,
    title: `Log Search - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M8 10.5h5"/></svg>',
    width: 1040, height: 740, minWidth: 460, minHeight: 420,
    contentHtml: `<div class="fx-app fx-sys"><div class="fx-root">
      <div class="fx-card">
        <div class="fx-title"><span>Where to look</span><span class="fx-muted" id="lCount"></span></div>
        <div class="fx-bar" style="margin:.6rem 0 .5rem">
          <select class="form-control fx-sel fx-grow" id="lFile" style="max-width:300px"><option value="">Add a log file…</option></select>
          <input class="form-control fx-grow" id="lPath" placeholder="or type a path, for example ~/app/logs/app.log" style="max-width:340px">
          <button class="btn btn-secondary" id="lAddFile">Add file</button>
          <select class="form-control fx-sel fx-grow" id="lUnit" style="max-width:240px"><option value="">Add a service (journal)…</option></select>
        </div>
        <div class="fx-chips" id="lSrc" style="min-height:36px"></div>
      </div>
      <div class="fx-card">
        <div class="fx-bar" style="margin:0 0 .7rem">
          <input class="form-control fx-grow" id="lPat" placeholder="Text or regular expression, for example error|timeout" style="min-width:240px">
          <button class="btn btn-primary" id="lSearch">Search</button>
          <button class="btn btn-secondary" id="lTail">Follow live</button>
        </div>
        <div class="fx-bar" style="margin:0;gap:1.1rem">
          <label class="fx-check"><input type="checkbox" id="lRegex"> Regular expression</label>
          <label class="fx-check"><input type="checkbox" id="lCase" checked> Ignore case</label>
          <label class="fx-check"><input type="checkbox" id="lInv"> Lines that do not match</label>
          <span class="fx-muted">Journal period</span>
          <select class="form-control fx-sel" id="lSince" style="width:auto"><option value="15m">15 minutes</option><option value="1h">1 hour</option><option value="6h">6 hours</option><option value="24h" selected>24 hours</option><option value="7d">7 days</option><option value="all">all</option></select>
          <span class="fx-muted">Context lines</span>
          <select class="form-control fx-sel" id="lCtx" style="width:auto"><option>0</option><option>1</option><option>2</option><option>3</option><option>5</option></select>
        </div>
      </div>
      <div class="fx-card" id="lOutCard" style="display:none">
        <div class="fx-title"><span id="lOutTitle">Results</span><span class="fx-actions" id="lOutBtns"></span></div>
        <div id="lOut"></div>
      </div></div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      const sources = [];
      let lines = [];
      const key = (s) => s.kind + ':' + (s.path || s.unit);

      const drawSources = () => {
        R('#lCount').textContent = sources.length ? `${sources.length} selected (up to 8)` : '';
        R('#lSrc').innerHTML = sources.length ? sources.map((s, i) => `<span class="fx-tag info">${esc(s.kind === 'file' ? s.path : s.unit + ' (journal)')} <a data-x="${i}" style="cursor:pointer;margin-left:.4rem">×</a></span>`).join('') : '<span class="fx-muted">Nothing selected yet. Pick a log file or a service above.</span>';
        R('#lSrc').querySelectorAll('[data-x]').forEach(a => a.onclick = () => { sources.splice(Number(a.dataset.x), 1); drawSources(); });
      };
      const add = (s) => {
        if (sources.length >= 8) { toast('Up to 8 sources at a time.', 'warning'); return; }
        if (!sources.some(x => key(x) === key(s))) sources.push(s);
        drawSources();
      };
      R('#lFile').onchange = (e) => { if (e.target.value) add({ kind: 'file', path: e.target.value }); e.target.value = ''; };
      R('#lUnit').onchange = (e) => { if (e.target.value) add({ kind: 'journal', unit: e.target.value }); e.target.value = ''; };
      R('#lAddFile').onclick = () => { const v = R('#lPath').value.trim(); if (v) { add({ kind: 'file', path: v }); R('#lPath').value = ''; } };
      R('#lPath').onkeydown = (e) => { if (e.key === 'Enter') R('#lAddFile').click(); };
      drawSources();

      const fillSources = (r) => {
        R('#lFile').innerHTML = '<option value="">Add a log file…</option>' + r.files.map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
        R('#lUnit').innerHTML = '<option value="">Add a service (journal)…</option>' + r.units.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
      };
      const SK = `logsearch:${self.serverId}:sources`;
      let srcLoaded = false;
      const loadSources = async () => {
        if (srcLoaded) return; srcLoaded = true;
        const r = await api(`${base}/sources`);
        if (!r.success) { srcLoaded = false; return; }
        cache.set(SK, r); fillSources(r);
      };
      const hit = cache.get(SK);
      if (hit) { fillSources(hit.v); srcLoaded = true; }
      else ['#lFile', '#lUnit'].forEach(i => R(i).addEventListener('focus', loadSources, { once: true }));
      if (params.service) add({ kind: 'journal', unit: params.service });

      // Highlighting: the same expression the server uses, so what you see matches what grep found.
      const matcher = () => {
        const p = R('#lPat').value; if (!p) return null;
        try { return new RegExp(R('#lRegex').checked ? p : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g' + (R('#lCase').checked ? 'i' : '')); } catch (_) { return null; }
      };
      const hl = (text, rx) => {
        if (!rx || R('#lInv').checked) return esc(text);
        let out = '', last = 0, m; rx.lastIndex = 0;
        while ((m = rx.exec(text)) && out.length < 20000) {
          if (m[0] === '') { rx.lastIndex++; continue; }
          out += esc(text.slice(last, m.index)) + '<mark>' + esc(m[0]) + '</mark>'; last = m.index + m[0].length;
        }
        return out + esc(text.slice(last));
      };
      const body_ = () => ({
        sources, pattern: R('#lPat').value, regex: R('#lRegex').checked, ignore_case: R('#lCase').checked, invert: R('#lInv').checked,
        since: R('#lSince').value, context: Number(R('#lCtx').value), max: 500
      });

      R('#lSearch').onclick = async () => {
        if (tail) stopTail();
        if (!sources.length) { toast('Choose a log file or a service first.', 'warning'); return; }
        if (!R('#lPat').value) { toast('Enter what to search for.', 'warning'); return; }
        R('#lOutCard').style.display = ''; R('#lOutTitle').textContent = 'Searching…'; R('#lOutBtns').innerHTML = '';
        R('#lOut').innerHTML = '<div class="fx-empty">Searching… large logs can take a while.</div>';
        R('#lSearch').disabled = true;
        const r = await api(`${base}/search`, 'POST', body_());
        R('#lSearch').disabled = false;
        if (!r.success) { R('#lOutTitle').textContent = 'Results'; R('#lOut').innerHTML = `<div class="fx-empty">${esc(r.error || 'The search failed.')}</div>`; return; }
        const rx = matcher();
        let total = 0;
        const html = r.results.map(g => {
          const n = g.lines.filter(l => /^\d+:/.test(l)).length; total += n;
          return `<div style="margin-bottom:1rem"><div class="fx-title" style="font-size:.82rem"><span class="fx-mono">${esc(g.label)}</span><span class="fx-actions">${g.error ? `<span class="fx-tag bad">${esc(g.error)}</span>` : `<span class="fx-tag ${n ? 'info' : ''}">${n} match${n === 1 ? '' : 'es'}${g.truncated ? '+' : ''}</span>`}</span></div>
            ${g.lines.length ? `<div class="fx-log" style="height:auto;max-height:340px">${g.lines.map(l => { const m = /^(\d+)([:-])(.*)$/.exec(l); return m ? `<div style="${m[2] === '-' ? 'opacity:.6' : ''}"><span class="fx-muted">${m[1]}</span> ${m[2] === ':' ? hl(m[3], rx) : esc(m[3])}</div>` : esc(l); }).join('')}</div>` : ''}</div>`;
        }).join('');
        R('#lOutTitle').textContent = `Results: ${total} matching line${total === 1 ? '' : 's'}`;
        R('#lOut').innerHTML = html;
      };
      R('#lPat').onkeydown = (e) => { if (e.key === 'Enter') R('#lSearch').click(); };

      // Live view
      const logEl = () => R('#lLive');
      const addLine = (l, rx, only) => {
        const el = logEl(); if (!el) return;
        if (only && rx && !(rx.lastIndex = 0, rx.test(l))) return;
        const d = document.createElement('div');
        const m = /^(\[[^\]]*\]) (.*)$/.exec(l);
        d.innerHTML = m ? `<span class="src">${esc(m[1])}</span> ${hl(m[2], rx)}` : hl(l, rx);
        el.appendChild(d);
        while (el.childElementCount > 3000) el.removeChild(el.firstChild);
      };
      const redraw = () => { const el = logEl(); if (!el) return; el.innerHTML = ''; const rx = matcher(), only = R('#lOnly') && R('#lOnly').checked; lines.forEach(l => addLine(l, rx, only)); el.scrollTop = el.scrollHeight; };
      const stopTail = async () => { if (!tail) return; const t = tail; tail = null; t.stop(); await t.cancel(); R('#lTail').textContent = 'Follow live'; const s = R('#lLiveState'); if (s) { s.textContent = 'STOPPED'; s.className = 'fx-tag warn'; } };
      const startTail = (jobId) => {
        R('#lOutCard').style.display = ''; R('#lOutTitle').textContent = 'Live logs';
        R('#lOutBtns').innerHTML = '<span class="fx-tag info" id="lLiveState">LIVE</span><label class="fx-check"><input type="checkbox" id="lOnly"> Only matching</label><label class="fx-check"><input type="checkbox" id="lPause"> Pause scrolling</label><button class="btn btn-secondary" id="lClear">Clear</button>';
        R('#lOut').innerHTML = '<div class="fx-log" id="lLive"></div>';
        lines = []; let rest = '';
        R('#lOnly').onchange = redraw; R('#lClear').onclick = () => { lines = []; redraw(); };
        R('#lTail').textContent = 'Stop following';
        tail = pollJob(base, jobId, {
          onOutput: (t) => {
            const parts = (rest + t).split('\n'); rest = parts.pop();
            const rx = matcher(), only = R('#lOnly') && R('#lOnly').checked;
            parts.forEach(l => { lines.push(l); addLine(l, rx, only); });
            if (lines.length > 6000) lines = lines.slice(-4000);
            const el = logEl(); if (el && !(R('#lPause') && R('#lPause').checked)) el.scrollTop = el.scrollHeight;
          },
          onDone: () => { tail = null; R('#lTail').textContent = 'Follow live'; const s = R('#lLiveState'); if (s) { s.textContent = 'ENDED'; s.className = 'fx-tag'; } }
        });
      };
      R('#lTail').onclick = async () => {
        if (tail) { await stopTail(); return; }
        if (!sources.length) { toast('Choose a log file or a service first.', 'warning'); return; }
        const r = await api(`${base}/tail`, 'POST', { sources });
        if (!r.success) { toast(r.error || 'Could not start', 'error'); return; }
        startTail(r.job_id);
      };
      R('#lPat').oninput = () => { if (tail) redraw(); };
    },
    onClose: () => { if (tail) { const t = tail; tail = null; t.stop(); t.cancel(); } }
  });
};
