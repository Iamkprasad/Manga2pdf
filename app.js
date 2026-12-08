const $ = (id) => document.getElementById(id);

async function start() {
  const url = $('url').value.trim();
  if (!url) return;
  $('go').disabled = true;
  $('statusText').textContent = 'Launching download mission...';
  setBadge('running', 'RUNNING');
  try {
    await fetch('/api/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
  } catch (e) {
    $('statusText').textContent = 'Could not reach local server.';
    $('go').disabled = false;
  }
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
    $('progress').textContent = `${s.done || 0} / ${s.total || 0} chapters`;
    $('percent').textContent = `${pct}%`;
    $('log').textContent = (s.log || []).length ? (s.log || []).slice(-40).join('\n') : 'No activity yet.';
    $('go').disabled = !!s.running;

    if (s.running) {
      setBadge('running', 'RUNNING');
      $('statusText').textContent = s.title ? `Downloading: ${s.title}` : 'Scanning chapters...';
    } else if (s.error) {
      setBadge('error', 'ERROR');
      $('statusText').textContent = s.error;
    } else if (s.total && s.done >= s.total) {
      setBadge('done', 'COMPLETE');
      $('statusText').textContent = s.title ? `Complete: ${s.title}` : 'Download complete.';
      loadPdfs();
    } else if (s.title) {
      setBadge('idle', 'READY');
      $('statusText').textContent = `Last run: ${s.title}`;
    } else {
      setBadge('idle', 'IDLE');
      $('statusText').textContent = 'Waiting for a mission...';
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
      li.innerHTML = `<a href="/pdfs/${encodeURIComponent(it.name).replace(/%2F/g,'/')}" target="_blank">${it.name}</a><span class="muted">${mb} MB</span>`;
      ul.appendChild(li);
    });
    if (!items.length) ul.innerHTML = '<li class="muted">No PDFs yet. Start a download.</li>';
  } catch (e) {}
}

$('go').addEventListener('click', start);
$('refresh').addEventListener('click', loadPdfs);
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
document.querySelectorAll('[data-url]').forEach(btn => btn.addEventListener('click', () => {
  $('url').value = btn.dataset.url;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}));

setInterval(poll, 2000);
poll();
loadPdfs();
