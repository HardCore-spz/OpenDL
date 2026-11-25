const listEl = document.getElementById('list');
const emptyEl = document.getElementById('empty');
const statusEl = document.getElementById('status');
const interceptEl = document.getElementById('intercept');
const btnRecord = document.getElementById('btnRecord');

function label(item) {
  try {
    const url = new URL(item.url);
    const name = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || url.hostname);
    return { name, host: url.hostname };
  } catch {
    return { name: item.url, host: '' };
  }
}

function setStatus(text, kind) {
  statusEl.textContent = text;
  statusEl.className = `status ${kind ?? ''}`;
}

async function send(item, button, tab) {
  button.disabled = true;
  button.textContent = '...';
  const payload = {
    url: item.url,
    referer: item.referer || tab?.url,
    origin: item.origin,
    cookie: item.cookie,
    title: item.title || tab?.title,
    hls: Boolean(item.hls),
  };
  const response = await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'send', payload }, (res) => resolve(res ?? { ok: false, error: 'không phản hồi' }));
  });
  if (response?.ok) {
    button.textContent = 'Đã gửi ✓';
    setStatus('Đã gửi sang OpenDL', 'ok');
  } else {
    button.disabled = false;
    button.textContent = 'Gửi';
    setStatus(response?.error || 'không gửi được', 'err');
  }
}

async function getItems(tabId) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'get-media', tabId }, (res) => resolve(res?.items ?? []));
  });
}

function refreshStatus() {
  chrome.runtime.sendMessage({ type: 'ping' }, (res) => {
    if (res?.ok) setStatus('đã kết nối app', 'ok');
    else setStatus(res?.error || 'chưa kết nối được app', 'err');
  });
}

async function main() {
  refreshStatus();
  setInterval(refreshStatus, 2500);

  if (interceptEl) {
    chrome.runtime.sendMessage({ type: 'get-settings' }, (res) => {
      interceptEl.checked = res?.interceptDownloads !== false;
    });
    interceptEl.addEventListener('change', () => {
      chrome.runtime.sendMessage({ type: 'set-settings', interceptDownloads: interceptEl.checked });
    });
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (btnRecord && tab?.id != null) {
    chrome.tabs.sendMessage(tab.id, { type: 'get-record-state' }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res?.recording) btnRecord.textContent = '■ Dừng ghi hình & Lưu vào OpenDL';
    });
    btnRecord.addEventListener('click', () => {
      chrome.tabs.sendMessage(tab.id, { type: 'trigger-record' }, (res) => {
        if (chrome.runtime.lastError) {
          setStatus('Hãy tải lại (F5) trang web rồi thử bấm lại', 'err');
          return;
        }
        window.close();
      });
    });
  }

  const items = tab?.id ? await getItems(tab.id) : [];
  if (items.length === 0) {
    emptyEl.hidden = false;
    return;
  }

  for (const item of items) {
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'meta';
    const { name, host } = label(item);
    const tag = item.hls ? 'HLS' : item.kind === 'file' ? 'FILE' : 'MEDIA';
    meta.innerHTML = '';

    const nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = `${tag} · ${name}`;
    const subEl = document.createElement('span');
    subEl.className = 'sub';
    subEl.textContent = host;
    meta.append(nameEl, subEl);

    const button = document.createElement('button');
    button.textContent = 'Gửi';
    button.addEventListener('click', () => void send(item, button, tab));

    li.append(meta, button);
    if (item.hls && tab?.id != null) {
      const relayBtn = document.createElement('button');
      relayBtn.className = 'btn-alt';
      relayBtn.textContent = '⚡';
      relayBtn.title = 'Tải HLS qua phiên trình duyệt rồi ghép MP4 trên OpenDL';
      relayBtn.addEventListener('click', () => {
        chrome.tabs.sendMessage(tab.id, { type: 'trigger-relay', item }, () => {
          if (chrome.runtime.lastError) {
            setStatus('Hãy tải lại (F5) trang web rồi thử lại', 'err');
            return;
          }
          window.close();
        });
      });
      li.appendChild(relayBtn);
    }
    listEl.appendChild(li);
  }
}

void main();
