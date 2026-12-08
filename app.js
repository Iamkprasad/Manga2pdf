const $ = (id) => document.getElementById(id);

async function start() {
  const url = $('url').value.trim();
  if (!url) return;
  $('go').disabled = true;
  $('statusText').textContent = 'Starting...';
  await fetch('/api/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url })
  });
}

function setBadge(kind, text) {
  const b = $('badge');
  b.className = 'badge ' + kind;
  b.textContent = text;
}

async function poll() {
  try {
    const s = await (await fetch('/api/status')).json();
    const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
    $('bar').style.width = pct + '%';
    $('progress').textContent = `${s.done || 0} / ${s.total || 0} chapters (${pct}%)`;
    $('log').textContent = (s.log || []).slice(-30).join('\n');
    $('go').disabled = !!s.running;

    if (s.running) {
      setBadge('running', 'running');
      $('statusText').textContent = s.title ? `Downloading: ${s.title}` : 'Downloading...';
    } else if (s.error) {
      setBadge('error', 'error');
      $('statusText').textContent = s.error;
    } else if (s.total && s.done >= s.total) {
      setBadge('done', 'done');
      $('statusText').textContent = s.title ? `Completed: ${s.title}` : 'Completed.';
      loadPdfs();
    } else if (s.title) {
      setBadge('idle', 'idle');
      $('statusText').textContent = `Last: ${s.title}`;
    } else {
      setBadge('idle', 'idle');
      $('statusText').textContent = 'Waiting for a URL.';
    }
  } catch (e) {}
}

async function loadPdfs() {
  try {
    const items = await (await fetch('/api/pdfs')).json();
    const ul = $('pdfs');
    ul.innerHTML = '';
    items.forEach(it => {
      const li = document.createElement('li');
      const mb = (it.size / 1048576).toFixed(1);
      li.innerHTML = `<a href="/pdfs/${encodeURIComponent(it.name).replace(/%2F/g,'/')}" target="_blank">${it.name}</a> <span class="muted">(${mb} MB)</span>`;
      ul.appendChild(li);
    });
    if (!items.length) ul.innerHTML = '<li class="muted">No PDFs yet</li>';
  } catch (e) {}
}

$('go').addEventListener('click', start);
$('refresh').addEventListener('click', loadPdfs);
document.querySelectorAll('[data-url]').forEach(btn => btn.addEventListener('click', () => { $('url').value = btn.dataset.url; }));
setInterval(poll, 2000);
poll();
loadPdfs();
