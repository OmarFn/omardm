'use strict';
const box = document.getElementById('status'), txt = document.getElementById('statusText');
fetch('http://127.0.0.1:47821/ping').then(r => r.json()).then(d => {
  if (d.ok) { box.classList.add('ok'); txt.textContent = 'OmarDM v' + d.version + ' is running'; }
  else txt.textContent = 'OmarDM is not responding';
}).catch(() => { txt.textContent = 'Start the OmarDM app, then check again'; });
document.getElementById('yt').onclick = () => chrome.tabs.create({ url: 'https://www.youtube.com/' });
const sw = document.getElementById('intercept');
chrome.storage.local.get({ intercept: true }, v => { sw.checked = v.intercept !== false; });
sw.addEventListener('change', () => chrome.storage.local.set({ intercept: sw.checked }));
