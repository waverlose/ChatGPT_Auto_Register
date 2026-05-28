// sidepanel.js

let state = { status: 'idle', currentStep: 0, currentRun: 0, totalRuns: 1, results: [], duckEmail: '' };
let config = { receiveMailType: '163', password: '', totalRuns: 1 };

document.addEventListener('DOMContentLoaded', async () => {
  // 绑定按钮
  document.getElementById('btnFetchDuck').addEventListener('click', fetchDuckEmail);
  document.getElementById('btnOpenMailbox').addEventListener('click', openMailbox);
  document.getElementById('btnGenPwd').addEventListener('click', genPassword);
  document.getElementById('btnStart').addEventListener('click', startRun);
  document.getElementById('btnPause').addEventListener('click', pauseRun);
  document.getElementById('btnStop').addEventListener('click', stopRun);
  document.getElementById('btnContinue').addEventListener('click', continueRun);
  document.getElementById('btnReset').addEventListener('click', resetRun);
  document.getElementById('btnClear').addEventListener('click', clearLogs);
  document.getElementById('btnCopyResults').addEventListener('click', copyResults);
  
  // 监听消息
  chrome.runtime.onMessage.addListener((msg) => {
    switch (msg.type) {
      case 'LOG_UPDATE': appendLog(msg.data); break;
      case 'STATUS_UPDATE': state = { ...state, ...msg.data }; updateUI(); break;
      case 'STEP_UPDATE': state.currentStep = msg.data.step; updateNodes(); break;
      case 'RESULT_UPDATE': state.results.push(msg.data); renderResults(); break;
    }
  });
  
  await loadState();
  await loadLogs();
  setInterval(updateStatus, 500);
});

async function loadState() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (res?.state) state = { ...state, ...res.state };
    if (res?.config) {
      config = { ...config, ...res.config };
      document.getElementById('receiveMailType').value = config.receiveMailType || '163';
      document.getElementById('password').value = config.password || '';
      document.getElementById('totalRuns').value = config.totalRuns || 1;
    }
    if (state.duckEmail) {
      const el = document.getElementById('duckEmail');
      el.textContent = state.duckEmail;
      el.classList.remove('empty');
    }
    updateUI();
  } catch (e) {}
}

async function saveConfig() {
  config.receiveMailType = document.getElementById('receiveMailType').value;
  config.password = document.getElementById('password').value.trim();
  config.totalRuns = parseInt(document.getElementById('totalRuns').value) || 1;
  try {
    await chrome.runtime.sendMessage({ type: 'SAVE_CONFIG', data: config });
  } catch (e) {}
}

function updateUI() {
  const dot = document.getElementById('statusDot');
  dot.className = 'status-dot';
  switch (state.status) {
    case 'running': dot.classList.add('running'); break;
    case 'paused': dot.classList.add('paused'); break;
    case 'success': dot.classList.add('success'); break;
    case 'error': dot.classList.add('error'); break;
  }
  
  const text = document.getElementById('statusText');
  switch (state.status) {
    case 'running': text.textContent = '运行中'; break;
    case 'paused': text.textContent = '已暂停'; break;
    case 'success': text.textContent = '完成'; break;
    case 'error': text.textContent = '失败'; break;
    default: text.textContent = '就绪';
  }
  
  document.getElementById('statusRound').textContent = 
    state.totalRuns > 0 ? `${state.currentRun}/${state.totalRuns}` : '';
  
  const fill = document.getElementById('progressFill');
  fill.style.width = state.totalRuns > 0 ? `${(state.currentRun/state.totalRuns)*100}%` : '0%';
  
  const isRunning = state.status === 'running';
  const isPaused = state.status === 'paused';
  document.getElementById('btnStart').disabled = isRunning;
  document.getElementById('btnPause').disabled = !isRunning && !isPaused;
  document.getElementById('btnPause').textContent = isPaused ? '继续运行' : '暂停运行';
  document.getElementById('btnStop').disabled = !isRunning && !isPaused;
  
  updateNodes();
}

function updateNodes() {
  for (let i = 1; i <= 6; i++) {
    const node = document.getElementById(`node-${i}`);
    node.className = 'node-btn';
    if (state.currentStep === i) node.classList.add('active');
    else if (state.currentStep > i) node.classList.add('completed');
  }
}

async function fetchDuckEmail() {
  const el = document.getElementById('duckEmail');
  el.textContent = '读取中...';
  el.classList.remove('empty');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'FETCH_DUCK_EMAIL' });
    if (res?.error) throw new Error(res.error);
    if (res?.email) {
      state.duckEmail = res.email;
      el.textContent = res.email;
    }
  } catch (e) {
    el.textContent = '失败: ' + e.message;
    el.classList.add('empty');
  }
}

async function openMailbox() {
  await saveConfig();
  try {
    await chrome.runtime.sendMessage({ type: 'OPEN_RECEIVE_MAILBOX' });
  } catch (e) {}
}

function genPassword() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*';
  let pwd = '';
  for (let i = 0; i < 16; i++) pwd += chars[Math.floor(Math.random() * chars.length)];
  document.getElementById('password').value = pwd;
}

async function startRun() {
  await saveConfig();
  state.status = 'running';
  state.currentStep = 0;
  state.currentRun = 0;
  state.results = [];
  updateUI();
  try {
    await chrome.runtime.sendMessage({ type: 'START_RUN' });
  } catch (e) {
    alert('启动失败: ' + e.message);
    state.status = 'idle';
    updateUI();
  }
}

async function pauseRun() {
  try {
    if (state.status === 'running') {
      await chrome.runtime.sendMessage({ type: 'PAUSE_RUN' });
      state.status = 'paused';
      updateUI();
    } else if (state.status === 'paused') {
      await chrome.runtime.sendMessage({ type: 'RESUME_RUN' });
      state.status = 'running';
      updateUI();
    }
  } catch (e) {}
}

async function stopRun() {
  try { await chrome.runtime.sendMessage({ type: 'STOP_RUN' }); } catch (e) {}
}

async function continueRun() {
  try { await chrome.runtime.sendMessage({ type: 'CONTINUE_RUN' }); } catch (e) {}
}

async function resetRun() {
  try { await chrome.runtime.sendMessage({ type: 'RESET_RUN' }); } catch (e) {}
  state.status = 'idle';
  state.currentStep = 0;
  state.currentRun = 0;
  state.results = [];
  updateUI();
  document.getElementById('resultSection').style.display = 'none';
}

function renderResults() {
  const section = document.getElementById('resultSection');
  const list = document.getElementById('resultList');
  if (state.results.length === 0) { section.style.display = 'none'; return; }
  section.style.display = 'block';
  list.innerHTML = state.results.map((r, i) => `
    <div class="result-item">
      <div class="result-label">第 ${i+1} 轮</div>
      <div class="result-value">邮箱: ${r.email}</div>
      <div class="result-value">密码: ${r.password}</div>
    </div>
  `).join('');
}

async function copyResults() {
  const emails = state.results.map(r => String(r.email || '').trim()).filter(Boolean);
  const text = emails.join('\n');
  if (!text) {
    appendLog({ timestamp: new Date().toLocaleTimeString(), type: 'warn', message: '没有可复制的邮箱' });
    return;
  }

  try {
    await writeClipboardText(text);
    appendLog({ timestamp: new Date().toLocaleTimeString(), type: 'ok', message: `已复制 ${emails.length} 个邮箱到剪贴板` });
  } catch (e) {
    appendLog({ timestamp: new Date().toLocaleTimeString(), type: 'error', message: `复制失败: ${e.message}` });
  }
}

async function writeClipboardText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // 侧边栏里 Clipboard API 可能因焦点/权限失败，继续走 DOM 复制兜底。
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();

  try {
    const copied = document.execCommand('copy');
    if (!copied) throw new Error('浏览器拒绝写入剪贴板');
  } finally {
    textarea.remove();
  }
}

async function loadLogs() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_LOGS' });
    if (res?.logs) {
      document.getElementById('logContainer').innerHTML = '';
      res.logs.forEach(appendLog);
    }
  } catch (e) {}
}

function appendLog(entry) {
  const container = document.getElementById('logContainer');
  const div = document.createElement('div');
  div.className = 'log-entry';
  div.innerHTML = `<span class="log-time">[${entry.timestamp}]</span> <span class="log-${entry.type}">${entry.message}</span>`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

function clearLogs() {
  document.getElementById('logContainer').innerHTML = '';
  try { chrome.runtime.sendMessage({ type: 'CLEAR_LOGS' }); } catch (e) {}
}

async function updateStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (res?.state) { state = { ...state, ...res.state }; updateUI(); }
  } catch (e) {}
}
