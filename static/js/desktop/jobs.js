const configServiceNames = { nginx: 'Nginx', apache: 'Apache', systemd: 'systemd' };
const configVersionDate = value => new Date(value.replace(' ', 'T') + 'Z').toLocaleString();

function displayConfigDiff(diff) {
  const view = document.createElement('section');
  view.className = 'activity-diff';
  if (!diff) {
    view.textContent = 'The live file already matches this version.';
    return view;
  }

  const lines = diff.split('\n').slice(2, -1);
  const summary = document.createElement('p');
  const added = lines.filter(line => line.startsWith('+')).length;
  const removed = lines.filter(line => line.startsWith('-')).length;
  summary.textContent = `${added} added · ${removed} removed`;
  const code = document.createElement('pre');
  code.tabIndex = 0;
  code.setAttribute('aria-label', 'Configuration changes');
  const rows = document.createDocumentFragment();
  for (const line of lines) {
    const row = document.createElement('span');
    if (line.startsWith('+')) row.className = 'diff-added';
    else if (line.startsWith('-')) row.className = 'diff-removed';
    else if (line.startsWith('@@') || line.startsWith('\\')) row.className = 'diff-context';
    row.textContent = line;
    rows.append(row);
  }
  code.append(rows);
  view.append(summary, code);
  return view;
}

async function reviewConfigSave(fetch, serverId, kind, name, content) {
  const response = await fetch(`/api/servers/${serverId}/activity/diff`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({kind, name, content})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not read the current configuration.');
  const apply = await DesktopModal.confirm({ title: 'Review configuration change',
    message: displayConfigDiff(result.diff).outerHTML,
    confirmText: 'Apply' });
  return apply ? result.expected : null;
}

DesktopAppsController.prototype.launchJobs = function () {
  const fetch = RequestScope.next();
  const base = `/api/servers/${this.serverId}/activity`;
  const api = async (path, data, method = data ? 'POST' : 'GET') => {
    const response = await fetch(base + path, {
      method, cache: 'no-store',
      ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error || 'Request failed.');
    return json;
  };
  const openFolder = path => this.launchFiles({path});
  return WindowManager.createWindow({
    appId: 'jobs', title: `Jobs & Config History — ${this.serverName}`, width: 780, height: 540, minWidth: 280,
    icon: window.SHELLMAN_APPS.find(app => app.id === 'jobs').icon,
    contentHtml: `<section class="sm-activity">
      <nav aria-label="Activity views"><button class="btn btn-ghost btn-sm" data-tab="jobs">Jobs</button><button class="btn btn-ghost btn-sm" data-tab="history">Config history</button></nav>
      <div class="activity-toolbar" hidden>
        <label><span class="form-label">Show jobs</span>
          <select class="form-control"><option value="all">All jobs</option><option value="active">Active</option>
          <option value="done">Completed</option><option value="error">Failed</option><option value="cancelled">Cancelled</option></select></label>
        <span class="activity-count"></span><div class="activity-actions"></div>
      </div>
      <div role="status"></div><main></main></section>`,
    onInit(body, win) {
      const main = body.querySelector('main'), status = body.querySelector('[role=status]');
      let tab = 'jobs', generation = 0, timer;
      const toolbar = body.querySelector('.activity-toolbar');
      const filter = toolbar.querySelector('select');
      const counts = toolbar.querySelector('.activity-count');
      let jobs = [], rendered = null;
      win.onClose = () => { ++generation; clearTimeout(timer); };
      function error(err) { status.textContent = err.message; }
      function button(label, action, primary = false) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-sm ' + (primary ? 'btn-primary' : 'btn-secondary');
        b.textContent = label;
        b.onclick = async () => {
          b.disabled = true;
          try { await action(); } catch (e) { error(e); } finally { b.disabled = false; }
        };
        return b;
      }
      let historyFilter = '';
      async function review(data, version, goBack = () => show('history')) {
        const current = ++generation;
        status.textContent = 'Comparing with the live file…';
        const result = await api('/diff', data);
        if (generation !== current) return;
        status.textContent = '';
        const file = version || data;
        const service = configServiceNames[file.kind] || file.kind;
        const title = document.createElement('h3');
        title.textContent = `${service} · ${file.name}`;
        const explanation = document.createElement('p');
        explanation.textContent = version
          ? `Live file → saved version #${version.id} from ${configVersionDate(version.created)}. Green lines will be added and red lines will be removed if you restore it.`
          : 'Live file → your edited file. Green lines will be added and red lines will be removed.';
        const actions = document.createElement('div');
        actions.className = 'activity-actions';
        main.replaceChildren(title, explanation, displayConfigDiff(result.diff), actions);
        actions.append(button(version ? 'Back to history' : 'Back to editor', goBack));
        if (!result.diff) return;
        actions.append(button(version ? 'Restore this version' : 'Save changes', async () => {
          if (version && !await DesktopModal.confirm({
            title: 'Restore saved configuration?',
            message: `Restore version #${version.id} of <strong>${escapeHtml(file.name)}</strong>? ShellMan keeps a copy of the current file before replacing it and checks the configuration.`,
            confirmText: 'Restore version'
          })) return;
          const res = await api('/apply', {...data, expected: result.expected});
          if (generation !== current) return;
          await show('history');
          status.textContent = version ? `Restored version #${version.id} of ${file.name}.` : res.message;
        }, true));
        actions.append(button('Compare again', () => review(data, version, goBack)));
      }

      function renderHistory(items) {
        const description = document.createElement('p');
        description.textContent = 'ShellMan saves a copy of the live file before it attempts a configuration change. Choose a saved version to compare it with the live file before restoring.';
        const actions = document.createElement('div');
        actions.className = 'activity-actions';
        actions.append(button('Edit live configuration', editor), button('Refresh', () => show('history')));
        const search = document.createElement('input');
        search.type = 'search';
        search.className = 'form-control';
        search.placeholder = 'Filter by filename or service';
        search.setAttribute('aria-label', search.placeholder);
        search.value = historyFilter;
        const results = document.createElement('div');
        results.className = 'activity-history-results';
        search.oninput = () => {
          historyFilter = search.value;
          renderFiles();
        };
        function renderFiles() {
          results.replaceChildren();
          const query = historyFilter.trim().toLowerCase();
          const files = new Map();
          for (const version of items) {
            const service = configServiceNames[version.kind] || version.kind;
            if (!`${service} ${version.name}`.toLowerCase().includes(query)) continue;
            const key = JSON.stringify([version.kind, version.name]);
            if (!files.has(key)) files.set(key, {service, name: version.name, versions: []});
            files.get(key).versions.push(version);
          }
          if (!files.size) {
            const empty = document.createElement('p');
            empty.className = 'activity-empty';
            empty.textContent = items.length ? 'No configuration files match this filter.' : 'Saved versions will appear here after you change an existing configuration through ShellMan.';
            results.append(empty);
          }
          for (const file of files.values()) {
            const group = document.createElement('details');
            group.open = files.size === 1;
            const summary = document.createElement('summary');
            const count = file.versions.length;
            summary.textContent = `${file.service} · ${file.name} · ${count} saved ${count === 1 ? 'version' : 'versions'}`;
            group.append(summary);
            for (const version of file.versions) {
              const row = document.createElement('div');
              row.className = 'activity-version';
              const detail = document.createElement('span');
              detail.textContent = `Version #${version.id} · ${configVersionDate(version.created)}`;
              row.append(detail, button('Compare with live file', () => review({version: version.id}, version)));
              group.append(row);
            }
            results.append(group);
          }
        }
        main.replaceChildren(description, actions, search, results);
        search.hidden = !items.length;
        renderFiles();
      }

      function editor() {
        main.innerHTML = `<form class="activity-editor">
          <label><span class="form-label">Service</span>
            <select class="form-control"><option value="nginx">Nginx</option><option value="apache">Apache</option>
              <option value="systemd">systemd</option></select></label>
          <label><span class="form-label">Configuration filename</span>
            <input class="form-control" required placeholder="example.conf"></label>
          <div class="activity-actions"><button type="submit" class="btn btn-primary btn-sm">Open file</button></div>
          </form>`;
        const form = main.querySelector('form');
        const select = form.querySelector('select'), input = form.querySelector('input');
        const submit = form.querySelector('[type=submit]');
        form.querySelector('.activity-actions').append(button('Back', () => show('history')));
        select.onchange = () => { input.placeholder = select.value === 'systemd' ? 'example.service' : 'example.conf'; };
        form.onsubmit = async event => {
          event.preventDefault();
          const data = {kind: select.value, name: input.value.trim()};
          const current = generation;
          submit.disabled = true;
          try {
            const result = await api('/read', data);
            if (generation !== current || !form.isConnected) return;
            const area = document.createElement('textarea');
            area.className = 'form-control';
            area.value = result.content;
            area.setAttribute('aria-label', data.name);
            const name = document.createElement('strong');
            name.textContent = data.name;
            const actions = document.createElement('div');
            actions.className = 'activity-actions';
            const showEditor = () => {
              main.replaceChildren(name, area, actions);
              status.textContent = '';
            };
            actions.append(button('Review changes', () => review({...data, content: area.value}, null, showEditor), true),
              button('Back to history', () => show('history')));
            showEditor();
          } catch (e) { if (form.isConnected) error(e); }
          finally { submit.disabled = false; }
        };
      }
      const isActive = item => ['queued', 'running', 'cancelling'].includes(item.status);
      const labels = {queued: 'Queued', running: 'Running', cancelling: 'Cancelling',
        done: 'Completed', error: 'Failed', cancelled: 'Cancelled'};

      function renderJobs() {
        if (tab !== 'jobs') return;
        const signature = JSON.stringify([filter.value, jobs]);
        if (signature === rendered) return;
        rendered = signature;
        const active = jobs.filter(isActive).length;
        counts.textContent = `${active} active · ${jobs.length - active} finished`;
        clearFinished.disabled = jobs.length === active;
        const fragment = document.createDocumentFragment();
        const sorted = [...jobs].sort((a, b) => Number(isActive(b)) - Number(isActive(a))
          || (a.status === 'queued' && b.status === 'queued' ? a.start_time - b.start_time : b.start_time - a.start_time));
        for (const item of sorted) {
          if (filter.value !== 'all' && (filter.value === 'active' ? !isActive(item) : item.status !== filter.value)) continue;
          const row = document.createElement('article');
          const title = document.createElement('strong');
          const detail = document.createElement('small');
          title.textContent = item.label;
          detail.textContent = `${labels[item.status] || item.status} · ${new Date(item.start_time * 1000).toLocaleString()}`;
          row.append(title, detail);
          if (item.destination) {
            const dest = document.createElement('small');
            dest.className = 'selectable';
            dest.textContent = item.destination;
            row.append(dest);
          }
          if (item.total > 0 || item.transferred > 0 || item.status === 'running') {
            const text = document.createElement('strong');
            if (item.total > 0) {
              const done = item.status === 'done' ? item.total : Math.min(item.transferred, item.total);
              const percent = item.status === 'done' ? 100 : Math.min(99, Math.floor(done / item.total * 100));
              text.textContent = `${formatBytes(done)} / ${formatBytes(item.total)} · ${percent}%`;
            } else {
              text.textContent = !item.transferred && item.kind === 'compress'
                ? 'Measuring archive input…' : `${formatBytes(item.transferred)} processed`;
            }
            row.append(text);
            if (item.total > 0 || item.status === 'running') {
              const bar = document.createElement('progress');
              bar.setAttribute('aria-label', item.label + ' progress');
              if (item.total > 0) {
                bar.max = item.total;
                bar.value = item.status === 'done' ? item.total : Math.min(item.transferred, item.total);
              }
              row.append(bar);
            }
          }
          if (item.error) {
            const msg = document.createElement('pre');
            msg.textContent = item.error;
            row.append(msg);
          }
          const actions = document.createElement('div');
          actions.className = 'activity-actions';
          const path = '/jobs/' + encodeURIComponent(item.task_id);
          const action = (name, handler) => {
            const control = button(name, handler);
            control.dataset.jobAction = item.task_id + '/' + name;
            actions.append(control);
          };
          if (item.cancellable && ['queued', 'running'].includes(item.status)) {
            action('Cancel job', async () => {
              if (item.status === 'running' && item.kind !== 'compress' && !await DesktopModal.confirm({
                title: 'Cancel job?', message: 'Files already written or moved may remain at the destination.',
                confirmText: 'Cancel job'
              })) return;
              await api(path + '/cancel', {});
              await show('jobs');
            });
          }
          if (!isActive(item)) {
            if (item.destination && item.status === 'done') action('Open destination', () => openFolder(item.destination));
            action('Remove entry', async () => {
              await api(path, null, 'DELETE');
              await show('jobs');
            });
          }
          if (actions.childElementCount) row.append(actions);
          fragment.append(row);
        }
        if (!fragment.childElementCount) {
          const empty = document.createElement('p');
          empty.className = 'activity-empty';
          empty.textContent = jobs.length ? 'No jobs match this filter.' : 'No jobs yet. Compress or extract files in File Manager to start.';
          fragment.append(empty);
        }
        const focused = document.activeElement?.dataset.jobAction;
        main.replaceChildren(fragment);
        if (focused) Array.from(main.querySelectorAll('[data-job-action]'))
          .find(control => control.dataset.jobAction === focused)?.focus({preventScroll: true});
      }

      const clearFinished = button('Clear finished', async () => {
        if (!await DesktopModal.confirm({
          title: 'Clear finished jobs?', message: 'This removes completed, failed and cancelled entries from history. Files and active jobs are kept.',
          confirmText: 'Clear finished'
        })) return;
        await api('/jobs', null, 'DELETE');
        await show('jobs');
      });
      toolbar.querySelector('.activity-actions').append(button('Refresh', () => show('jobs')), clearFinished);
      filter.onchange = renderJobs;

      async function show(next) {
        if (tab !== next) {
          rendered = null;
          main.replaceChildren();
        }
        tab = next;
        toolbar.hidden = tab !== 'jobs';
        clearTimeout(timer);
        const current = ++generation;
        body.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
        status.textContent = '';
        try {
          const {items} = await api('/' + next);
          if (generation !== current) return;
          if (next === 'jobs') {
            jobs = items;
            renderJobs();
          } else {
            renderHistory(items);
          }
        } catch (e) { if (current === generation) error(e); }
        if (tab === 'jobs' && current === generation) timer = setTimeout(() => show('jobs'), 2000);
      }
      body.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));
      clearFinished.disabled = true;
      show('jobs');
    }
  });
};
