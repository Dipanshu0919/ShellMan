/* Disk Usage Analyzer: how much space each folder and file under a path uses, as a treemap you can drill into. */
DesktopAppsController.prototype.launchDiskUsage = function (params = {}) {
  const { esc, api, toast, bytes, cache } = window.SMUI;
  const self = this;
  const base = `/api/servers/${this.serverId}/diskusage`;
  WindowManager.createWindow({
    appId: 'diskusage', multiInstance: false,
    title: `Disk Usage - ${this.serverName}`,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h10M13 3v18M13 14h8"/></svg>',
    width: 1000, height: 720, minWidth: 440, minHeight: 400,
    contentHtml: `<div class="fx-app fx-sys"><div class="fx-root">
      <div class="fx-card">
        <div class="fx-title"><span>Where is the space going?</span><span class="fx-muted" id="dFs"></span></div>
        <div class="fx-bar" style="margin:.7rem 0 .4rem">
          <input class="form-control fx-grow" id="dPath" value="${esc(params.path || '~/')}" placeholder="Folder on the server, for example ~/projects/" style="max-width:420px">
          <button class="btn btn-primary" id="dGo">Scan</button>
          <button class="btn btn-secondary" id="dUp">Up one level</button>
        </div>
        <div class="fx-chips" id="dQuick" style="border:0;padding:0;max-height:none"><span class="fx-muted">Quick:</span>
          <a class="fx-muted" data-p="~/" style="cursor:pointer">~/</a><a class="fx-muted" data-p="/home/" style="cursor:pointer">/home/</a><a class="fx-muted" data-p="/tmp/" style="cursor:pointer">/tmp/</a><a class="fx-muted" data-p="/" style="cursor:pointer">/ (whole disk, slow)</a></div>
      </div>
      <div class="fx-card" id="dRes" style="display:none">
        <div class="fx-title"><span class="fx-crumbs" id="dCrumbs"></span><span id="dTotal" class="fx-muted"></span></div>
        <div class="fx-tree" id="dTree"></div>
        <div class="fx-wrap" style="margin-top:1rem" id="dList"></div>
      </div>
      <div id="dMsg"></div></div></div>`,
    onInit: (body) => {
      const R = (s) => body.querySelector(s);
      let cur = null, busy = false;
      const color = (name, type, i) => {
        if (type === 'file') return `hsl(${200 + (i * 7) % 40} 35% 38%)`;
        if (type === 'link') return 'hsl(270 25% 40%)';
        return `hsl(${(28 + i * 29) % 360} 55% 38%)`;
      };

      // Squarified treemap (Bruls et al.): places items so that tiles stay close to squares.
      const squarify = (items, x, y, w, h) => {
        const out = [];
        const total = items.reduce((s, i) => s + i.size, 0);
        if (!total) return out;
        const scale = (w * h) / total;
        const nodes = items.map(i => ({ it: i, a: i.size * scale }));
        const worst = (row, side) => {
          const s = row.reduce((t, n) => t + n.a, 0);
          let mx = 0, mn = Infinity;
          row.forEach(n => { mx = Math.max(mx, n.a); mn = Math.min(mn, n.a); });
          return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
        };
        const layout = (row, rx, ry, rw, rh) => {
          const s = row.reduce((t, n) => t + n.a, 0);
          if (rw >= rh) {
            const cw = s / rh; let cy = ry;
            row.forEach(n => { const ch = n.a / cw; out.push({ it: n.it, x: rx, y: cy, w: cw, h: ch }); cy += ch; });
            return [rx + cw, ry, rw - cw, rh];
          }
          const ch = s / rw; let cx = rx;
          row.forEach(n => { const cw = n.a / ch; out.push({ it: n.it, x: cx, y: ry, w: cw, h: ch }); cx += cw; });
          return [rx, ry + ch, rw, rh - ch];
        };
        let rx = x, ry = y, rw = w, rh = h, row = [], i = 0;
        while (i < nodes.length) {
          const side = Math.min(rw, rh), n = nodes[i];
          if (!row.length || worst(row.concat(n), side) <= worst(row, side)) { row.push(n); i++; }
          else { [rx, ry, rw, rh] = layout(row, rx, ry, rw, rh); row = []; }
        }
        if (row.length) layout(row, rx, ry, rw, rh);
        return out;
      };

      const draw = (d) => {
        const tree = R('#dTree');
        const w = tree.clientWidth, h = tree.clientHeight;
        const list = d.items.filter(i => i.size > 0).slice(0, 60);
        if (d.other > 0 && d.other > d.total * 0.002) list.push({ name: 'other / hidden', size: d.other, type: 'other' });
        const tiles = squarify(list, 0, 0, w, h);
        tree.innerHTML = '';
        tiles.forEach((t, i) => {
          const el = document.createElement('div');
          el.className = 'fx-tile' + (t.it.type === 'dir' ? ' dir' : '');
          el.style.cssText = `left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px;background:${t.it.type === 'other' ? 'hsl(0 0% 30%)' : color(t.it.name, t.it.type, i)}`;
          el.title = `${t.it.name}\n${bytes(t.it.size)} (${(t.it.size / d.total * 100).toFixed(1)}%)`;
          if (t.w > 54 && t.h > 30) el.innerHTML = `<b>${esc(t.it.name)}${t.it.type === 'dir' ? '/' : ''}</b><span>${bytes(t.it.size)}</span>`;
          if (t.it.type === 'dir') el.onclick = () => scan(d.path.replace(/\/$/, '') + '/' + t.it.name);
          tree.appendChild(el);
        });
      };

      const scan = async (path, force = false) => {
        if (busy) return;
        if (!force) { const c = cache.get(`diskusage:${self.serverId}:${path.replace(/(.)\/$/, '$1')}`); if (c) { show(c.v, c); return; } }
        busy = true;
        R('#dMsg').innerHTML = `<div class="fx-card fx-empty">Scanning ${esc(path)}… large folders can take up to a minute.</div>`;
        R('#dGo').disabled = true;
        const d = await api(`${base}?path=${encodeURIComponent(path)}`);
        busy = false; R('#dGo').disabled = false;
        if (!d.success) { R('#dMsg').innerHTML = `<div class="fx-card fx-empty">${esc(d.error || 'The scan failed.')}</div>`; return; }
        cache.set(`diskusage:${self.serverId}:${d.path}`, d); cache.set(`diskusage:${self.serverId}:last`, d.path);
        show(d, cache.get(`diskusage:${self.serverId}:${d.path}`));
      };
      const show = (d, hit) => {
        R('#dMsg').innerHTML = hit ? `<div class="fx-muted">${esc(cache.stamp(hit))}. Press "Scan" for fresh sizes.</div>` : '';
        cur = d; R('#dPath').value = d.path;
        R('#dRes').style.display = '';
        const parts = d.path.split('/').filter(Boolean);
        let acc = '';
        R('#dCrumbs').innerHTML = `<a data-c="/">/</a>` + parts.map(p => { acc += '/' + p; return ` <span>›</span> <a data-c="${esc(acc)}">${esc(p)}</a>`; }).join('');
        R('#dCrumbs').querySelectorAll('a').forEach(a => a.onclick = () => scan(a.dataset.c));
        R('#dTotal').textContent = `${bytes(d.total)} in this folder`;
        if (d.fs && d.fs.size) {
          const pct = Math.round(d.fs.used / d.fs.size * 100);
          R('#dFs').innerHTML = `Disk ${esc(d.fs.mount)}: ${bytes(d.fs.used)} of ${bytes(d.fs.size)} used (${pct}%), ${bytes(d.fs.avail)} free`;
        }
        draw(d);
        const rows = d.items.slice(0, 100);
        R('#dList').innerHTML = rows.length ? `<table class="fx-table"><thead><tr><th>Name</th><th>Size</th><th style="width:30%">Share</th></tr></thead><tbody>${rows.map(i => {
          const p = d.total ? i.size / d.total * 100 : 0;
          return `<tr class="${i.type === 'dir' ? 'fx-click' : ''}" data-n="${i.type === 'dir' ? esc(i.name) : ''}"><td class="fx-mono">${esc(i.name)}${i.type === 'dir' ? '/' : ''}</td><td class="nw">${bytes(i.size)}</td>
            <td><div class="fx-meter ${p > 60 ? 'bad' : p > 30 ? 'warn' : ''}"><i style="width:${Math.max(1, p)}%"></i></div></td></tr>`;
        }).join('')}</tbody></table>` : '<div class="fx-empty">This folder is empty.</div>';
        R('#dList').querySelectorAll('tr[data-n]').forEach(tr => { if (tr.dataset.n) tr.onclick = () => scan(d.path.replace(/\/$/, '') + '/' + tr.dataset.n); });
      };
      R('#dGo').onclick = () => scan(R('#dPath').value.trim() || '~/', true);
      R('#dPath').onkeydown = (e) => { if (e.key === 'Enter') R('#dGo').click(); };
      R('#dUp').onclick = () => { if (cur && cur.parent) scan(cur.parent); };
      R('#dQuick').querySelectorAll('[data-p]').forEach(a => a.onclick = () => scan(a.dataset.p));
      let rt; const ro = new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { if (cur && R('#dTree').clientWidth) draw(cur); }, 150); });
      ro.observe(R('#dTree'));
      const lastP = cache.get(`diskusage:${self.serverId}:last`);
      const lastD = lastP && cache.get(`diskusage:${self.serverId}:${lastP.v}`);
      if (lastD) show(lastD.v, lastD);
      else R('#dMsg').innerHTML = '<div class="fx-card fx-empty">Nothing scanned yet. Choose a folder and press "Scan".</div>';
    }
  });
};
