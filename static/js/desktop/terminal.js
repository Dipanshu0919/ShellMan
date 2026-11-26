/**
 * ShellMan OS: Terminal Application (terminal.js)
 */

DesktopAppsController.prototype.launchTerminal = function (params = {}) {
    // An open terminal window of this server gets a new tab instead of another window.
    // Only an explicit separateWindow (the "Window" button) opens a second window.
    if (!params.separateWindow) {
      const existing = WindowManager.getWindowByAppId('terminal');
      if (existing && existing.termServerId === this.serverId && typeof existing.addTerminalTab === 'function') {
        if (existing.isMinimized) WindowManager.restoreWindow(existing.id);
        WindowManager.focusWindow(existing.id);
        if (params.newWindow || params.path || params.cwd) existing.addTerminalTab({ path: params.path || params.cwd || '', command: params.command || '' });
        return existing;
      }
    }

    const termWinId = 'term_' + Date.now();
    const initialPath = params.path || params.cwd || '';
    const folderName = initialPath ? (initialPath.split('/').filter(Boolean).pop() || initialPath) : '';
    const title = params.title || (initialPath ? `Terminal: ${folderName}` : 'Terminal');
    const savedThemeKey = localStorage.getItem('shellman_terminal_theme') || 'shellman';
    const activeTheme = SHELLMAN_TERMINAL_THEMES[savedThemeKey] || SHELLMAN_TERMINAL_THEMES.shellman;

    const fetch = RequestScope.next(); // requests of this window are cancelled when it closes
    return WindowManager.createWindow({
      appId: 'terminal',
      multiInstance: true,
      title: `${title} - ${this.serverName}`,
      icon: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="5" fill="#0f172a"/><polyline points="5 17 11 11 5 5" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line x1="13" y1="19" x2="19" stroke="#00f2fe" stroke-width="2" stroke-linecap="round"/></svg>',
      width: 840,
      height: 520,
      minWidth: 420,
      minHeight: 260,
      contentHtml: `
        <div class="terminal-app-container" style="height:100%; display:flex; flex-direction:column; background:${activeTheme.background};">
          <div class="terminal-toolbar" style="height:36px; background:var(--bg-system); border-bottom:1px solid var(--sm-line-strong); display:flex; align-items:center; justify-content:space-between; padding:0 0.65rem;">
            <div style="display:flex; align-items:center; gap:0.4rem;">
              <span class="status-dot connected" id="dot_${termWinId}"></span>
              <span style="font-family:var(--font-mono); font-size:0.74rem; color:var(--text-secondary); white-space:nowrap;" id="status_${termWinId}">PTY Active</span>
              <span style="color:var(--text-muted); font-size:0.7rem; font-family:var(--font-mono); margin-left:0.3rem; white-space:nowrap;" id="dim_${termWinId}">80x24</span>
            </div>
            <div style="display:flex; align-items:center; gap:0.3rem;">
              <div style="display:flex; align-items:center; gap:0.25rem; margin-right:0.2rem;">
                <span style="font-size:0.68rem; color:var(--text-muted); font-family:var(--font-mono);">Theme:</span>
                <select class="form-control" id="theme_${termWinId}" data-terminal-theme-select style="font-size:0.68rem; height:24px; padding:0 4px; background:var(--bg-surface-elevated); color:var(--text-secondary); border:1px solid rgba(var(--wash),0.1); border-radius:4px; outline:none; cursor:pointer;" title="Terminal Color Theme">
                  ${Object.values(SHELLMAN_TERMINAL_THEMES).map(t => `<option value="${t.id}" ${savedThemeKey === t.id ? 'selected' : ''}>${t.name}</option>`).join('')}
                </select>
              </div>
              <div style="display:flex; align-items:center; gap:0.25rem; margin-right:0.2rem;">
                <span style="font-size:0.68rem; color:var(--text-muted); font-family:var(--font-mono);">Idle:</span>
                <select class="form-control" id="idle_${termWinId}" style="font-size:0.68rem; height:24px; padding:0 4px; background:var(--bg-surface-elevated); color:var(--text-secondary); border:1px solid rgba(var(--wash),0.1); border-radius:4px; outline:none; cursor:pointer;" title="Auto-disconnect this session after no typing for a while. Off keeps the session open.">
                  <option value="0" selected>Never disconnect</option>
                  <option value="5">Disconnect after 5 min</option>
                  <option value="15">Disconnect after 15 min</option>
                  <option value="30">Disconnect after 30 min</option>
                  <option value="60">Disconnect after 1 hour</option>
                </select>
              </div>
              <button class="btn btn-ghost btn-sm" id="newWin_${termWinId}" title="Open a separate terminal window">
                <svg style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                Window
              </button>
              <button class="btn btn-ghost btn-sm" id="copy_${termWinId}" title="Copy Terminal Buffer">
                <svg style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                Copy
              </button>
              <button class="btn btn-ghost btn-sm" id="clear_${termWinId}" title="Clear Screen">
                <svg style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path></svg>
                Clear
              </button>
              <button class="btn btn-ghost btn-sm" id="reconnect_${termWinId}" title="Reconnect Session">
                <svg style="width:12px;height:12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>
                Reconnect
              </button>
            </div>
          </div>
          <div id="tabs_${termWinId}" class="term-tabs" style="display:flex; align-items:stretch; height:30px; background:var(--bg-system); border-bottom:1px solid var(--sm-line-strong); overflow-x:auto; overflow-y:hidden; flex-shrink:0; scrollbar-width:none;"></div>
          <div id="screens_${termWinId}" style="flex:1; width:100%; min-height:0; position:relative;"></div>
        </div>
      `,
      onInit: (bodyEl, winObj) => {
        const statusEl = bodyEl.querySelector(`#status_${termWinId}`);
        const dotEl = bodyEl.querySelector(`#dot_${termWinId}`);
        const dimEl = bodyEl.querySelector(`#dim_${termWinId}`);
        const themeSelect = bodyEl.querySelector(`#theme_${termWinId}`);
        const idleSelect = bodyEl.querySelector(`#idle_${termWinId}`);
        const tabsEl = bodyEl.querySelector(`#tabs_${termWinId}`);
        const screensEl = bodyEl.querySelector(`#screens_${termWinId}`);

        if (themeSelect) {
          themeSelect.addEventListener('change', (e) => {
            applyShellmanTerminalTheme(e.target.value);
          });
        }

        winObj.termServerId = this.serverId;
        const serverId = this.serverId;
        const baseFontPx = parseFloat(localStorage.getItem('shellman_font_size') || '16');
        window._shellmanTerminals = window._shellmanTerminals || new Set();

        const sessions = [];
        let active = null;
        let counter = 0;

        // Shows the state of the active tab in the toolbar.
        const paintToolbar = () => {
          if (!active) return;
          dotEl.className = 'status-dot ' + active.dotClass;
          statusEl.textContent = active.statusText;
          if (dimEl) dimEl.textContent = `${active.term.cols}x${active.term.rows}`;
          if (idleSelect) idleSelect.value = String(active.idleMin);
        };

        const fitActive = () => {
          if (!active) return;
          try { active.fit.fit(); active.sendResize(); } catch (_) {}
        };

        const activate = (sess) => {
          if (!sess) return;
          active = sess;
          sessions.forEach(x => {
            const on = x === sess;
            x.screenEl.style.display = on ? 'block' : 'none';
            x.tabEl.style.background = on ? 'var(--bg-surface-elevated, rgba(255,255,255,0.06))' : 'transparent';
            x.tabEl.style.color = on ? 'var(--text-primary)' : 'var(--text-muted)';
            x.tabEl.style.borderBottomColor = on ? 'var(--sm-accent)' : 'transparent';
          });
          paintToolbar();
          setTimeout(() => { fitActive(); try { sess.term.focus(); } catch (_) {} }, 30);
          try { sess.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (_) {}
        };

        const closeSession = (sess) => {
          const i = sessions.indexOf(sess);
          if (i < 0) return;
          sess.destroy();
          sessions.splice(i, 1);
          sess.tabEl.remove();
          sess.screenEl.remove();
          if (sessions.length === 0) { WindowManager.closeWindow(winObj.id); return; }
          if (active === sess) activate(sessions[Math.min(i, sessions.length - 1)]);
        };

        // Turns a (multi-line) command into one safe keystroke payload for the shell
        const buildRunPayload = (cmd) => {
          const b64 = btoa(unescape(encodeURIComponent(cmd)));
          if (b64.length <= 3000) return `clear; ( eval "$(echo ${b64} | base64 -d)" )\n`;
          const f = `/tmp/.shellman_act_${Date.now()}`;
          return `cat > ${f} <<'SMEOF'\n${b64.match(/.{1,76}/g).join('\n')}\nSMEOF\nclear; ( eval "$(base64 -d ${f})" ); rm -f ${f}\n`;
        };

        const createSession = (opts = {}) => {
          const path = opts.path || '';
          let pendingCommand = opts.command || '';
          const folder = path ? (path.split('/').filter(Boolean).pop() || path) : '';
          const sess = {
            id: ++counter, path, idleMin: 0, dotClass: 'connected', statusText: 'PTY Active',
            socket: null, pingTimer: null, idleTimer: null
          };
          sess.title = folder || `Terminal ${sess.id}`;

          const theme = SHELLMAN_TERMINAL_THEMES[localStorage.getItem('shellman_terminal_theme') || 'shellman'] || SHELLMAN_TERMINAL_THEMES.shellman;

          // screen
          sess.screenEl = document.createElement('div');
          sess.screenEl.style.cssText = `position:absolute; inset:0; overflow:hidden; padding:4px; box-sizing:border-box; display:none;`;
          screensEl.appendChild(sess.screenEl);

          // tab
          sess.tabEl = document.createElement('div');
          sess.tabEl.style.cssText = 'display:flex; align-items:center; gap:0.4rem; padding:0 0.55rem 0 0.7rem; min-width:96px; max-width:200px; cursor:pointer; font-family:var(--font-mono); font-size:0.72rem; border-right:1px solid var(--sm-line-strong); border-bottom:2px solid transparent; white-space:nowrap; flex-shrink:0; user-select:none;';
          sess.tabEl.title = path || sess.title;
          sess.tabEl.innerHTML = '<span class="status-dot connected" style="flex-shrink:0;"></span><span class="tt" style="flex:1; overflow:hidden; text-overflow:ellipsis;"></span><span class="tx" title="Close tab" style="opacity:0.6; font-size:0.9rem; line-height:1; padding:0 2px; border-radius:3px;">&times;</span>';
          sess.tabEl.querySelector('.tt').textContent = sess.title;
          const tabDot = sess.tabEl.querySelector('.status-dot');
          const tx = sess.tabEl.querySelector('.tx');
          tx.onmouseenter = () => { tx.style.opacity = '1'; };
          tx.onmouseleave = () => { tx.style.opacity = '0.6'; };
          tx.onclick = (e) => { e.stopPropagation(); closeSession(sess); };
          sess.tabEl.onclick = () => activate(sess);
          sess.tabEl.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); closeSession(sess); } };
          tabsEl.insertBefore(sess.tabEl, plusBtn);

          const setStatus = (text, dot) => {
            sess.statusText = text;
            sess.dotClass = dot;
            tabDot.className = 'status-dot ' + dot;
            if (active === sess) paintToolbar();
          };

          // terminal
          const term = new Terminal({
            cursorBlink: true,
            cursorStyle: 'bar',
            fontSize: Math.max(10, Math.round(14 * (baseFontPx / 16))),
            fontFamily: (window.ShellmanLook ? window.ShellmanLook.monoStack() : 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'),
            theme,
            allowProposedApi: true,
            scrollback: 5000,
            macOptionIsMeta: true
          });
          sess.term = term;
          const fit = new FitAddon.FitAddon();
          sess.fit = fit;
          term.loadAddon(fit);
          term._fitAddon = fit;
          window._shellmanTerminals.add(term);
          if (window.WebLinksAddon) term.loadAddon(new WebLinksAddon.WebLinksAddon());
          sess.screenEl.style.display = 'block';   // xterm needs a visible box to measure
          term.open(sess.screenEl);
          if (active !== sess) sess.screenEl.style.display = 'none';

          const armIdle = () => {
            clearTimeout(sess.idleTimer); sess.idleTimer = null;
            if (!sess.idleMin || !sess.socket || sess.socket.readyState !== WebSocket.OPEN) return;
            sess.idleTimer = setTimeout(() => {
              if (!sess.socket || sess.socket.readyState !== WebSocket.OPEN) return;
              term.write(`\r\n[Disconnected: idle for ${sess.idleMin} min. Press Reconnect to continue.]\r\n`);
              try { sess.socket.close(); } catch (_) {}
              setStatus('Idle disconnect', 'disconnected');
            }, sess.idleMin * 60 * 1000);
          };
          sess.armIdle = armIdle;

          sess.sendResize = () => {
            if (active === sess && dimEl) dimEl.textContent = `${term.cols}x${term.rows}`;
            if (sess.socket && sess.socket.readyState === WebSocket.OPEN) {
              sess.socket.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
            }
          };

          sess.connect = () => {
            setStatus('Connecting...', '');
            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            let url = `${protocol}//${window.location.host}/ws/terminal/${serverId}?cols=${term.cols || 80}&rows=${term.rows || 24}`;
            if (path) url += `&cwd=${encodeURIComponent(path)}&path=${encodeURIComponent(path)}`;
            const sock = new WebSocket(url);
            sess.socket = sock;

            sock.onopen = () => {
              setStatus('PTY Active', 'connected');
              sess.sendResize();
              if (active === sess) term.focus();
              if (pendingCommand) {
                const payload = buildRunPayload(pendingCommand);
                pendingCommand = '';
                // wait for the shell prompt and the initial cd before typing the command
                setTimeout(() => {
                  if (sess.socket && sess.socket.readyState === WebSocket.OPEN) sess.socket.send(JSON.stringify({ type: 'input', data: payload }));
                }, 1200);
              }
              // Keep-alive so proxies / NAT (nginx, Cloudflare, mobile networks) do not drop a quiet socket.
              clearInterval(sess.pingTimer);
              sess.pingTimer = setInterval(() => {
                if (sess.socket && sess.socket.readyState === WebSocket.OPEN) sess.socket.send(JSON.stringify({ type: 'ping' }));
              }, 25000);
              armIdle();
            };
            sock.onmessage = (evt) => {
              try {
                const msg = JSON.parse(evt.data);
                if (msg.type === 'data') term.write(msg.data);
                else if (msg.type === 'open_file') DesktopApps.launch('code', { path: msg.path });
                else if (msg.type === 'closed') {
                  term.write(msg.data || '\r\n[Session Disconnected]\r\n');
                  setStatus('Closed', 'disconnected');
                }
              } catch (_) {
                term.write(evt.data);
              }
            };
            sock.onclose = () => {
              if (sock !== sess.socket) return;   // stale socket from a Reconnect
              clearInterval(sess.pingTimer); clearTimeout(sess.idleTimer);
              if (sess.statusText !== 'Idle disconnect' && sess.statusText !== 'Closed') setStatus('Disconnected', 'disconnected');
            };
            sock.onerror = () => setStatus('Error', 'disconnected');
          };

          // Keyboard handler: traps Ctrl+C, Ctrl+V, Ctrl+S, Ctrl+D, Ctrl+Z, Ctrl+K
          term.attachCustomKeyEventHandler((e) => {
            if (e.ctrlKey && e.key.toLowerCase() === 'c' && term.hasSelection()) return true;
            if ((e.ctrlKey && e.key.toLowerCase() === 'v') || (e.shiftKey && e.key === 'Insert')) return true;
            if (e.ctrlKey && !e.altKey) {
              const key = e.key.toLowerCase();
              if (['s', 'w', 'o', 'f', 'p', 'd', 'j', 'k', 'r', 'n', 't', 'g', 'h'].includes(key)) {
                if (e.type === 'keydown') {
                  e.preventDefault();
                  e.stopPropagation();
                  const code = key.charCodeAt(0) - 96;
                  armIdle();
                  if (sess.socket && sess.socket.readyState === WebSocket.OPEN) {
                    sess.socket.send(JSON.stringify({ type: 'input', data: String.fromCharCode(code) }));
                  }
                }
                return false;
              }
            }
            return true;
          });
          term.onData((data) => {
            armIdle();
            if (sess.socket && sess.socket.readyState === WebSocket.OPEN) {
              sess.socket.send(JSON.stringify({ type: 'input', data }));
            }
          });

          sess.destroy = () => {
            window._shellmanTerminals.delete(term);
            clearInterval(sess.pingTimer); clearTimeout(sess.idleTimer);
            if (sess.socket) { try { sess.socket.close(); } catch (_) {} }
            try { term.dispose(); } catch (_) {}
          };

          sessions.push(sess);
          activate(sess);
          sess.connect();
          return sess;
        };

        // "+" button at the end of the tab bar
        const plusBtn = document.createElement('div');
        plusBtn.title = 'New terminal tab';
        plusBtn.style.cssText = 'display:flex; align-items:center; justify-content:center; width:32px; cursor:pointer; color:var(--text-muted); font-size:1.05rem; flex-shrink:0; user-select:none;';
        plusBtn.textContent = '+';
        plusBtn.onmouseenter = () => { plusBtn.style.color = 'var(--text-primary)'; };
        plusBtn.onmouseleave = () => { plusBtn.style.color = 'var(--text-muted)'; };
        plusBtn.onclick = () => createSession({});
        tabsEl.appendChild(plusBtn);

        // Toolbar controls act on the active tab
        if (idleSelect) idleSelect.onchange = () => {
          if (!active) return;
          active.idleMin = parseInt(idleSelect.value, 10) || 0;
          active.armIdle();
        };
        const newWinBtn = bodyEl.querySelector(`#newWin_${termWinId}`);
        if (newWinBtn) newWinBtn.onclick = () => DesktopApps.launch('terminal', { separateWindow: true });
        bodyEl.querySelector(`#clear_${termWinId}`).onclick = () => { if (active) active.term.clear(); };
        bodyEl.querySelector(`#copy_${termWinId}`).onclick = () => {
          if (!active) return;
          const buffer = active.term.buffer.active;
          const lines = [];
          for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i).translateToString(true));
          navigator.clipboard.writeText(lines.join('\n')).then(() => {
            if (window.showToast) window.showToast('Terminal buffer copied', 'success');
          });
        };
        bodyEl.querySelector(`#reconnect_${termWinId}`).onclick = () => {
          if (!active) return;
          if (active.socket) { try { active.socket.close(); } catch (_) {} }
          active.term.reset();
          active.connect();
        };

        winObj.addTerminalTab = (o) => createSession(o || {});
        createSession({ path: initialPath, command: params.command || '' });

        setTimeout(fitActive, 120);
        winObj.onResize = fitActive;
        winObj.onClose = () => {
          sessions.slice().forEach(x => x.destroy());
          sessions.length = 0;
        };
      }
    });
};
