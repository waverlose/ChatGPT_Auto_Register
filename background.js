// background.js - ChatGPT-Register

const CHATGPT_HOME_URL = 'https://chatgpt.com/';
const DUCK_URL = 'https://duckduckgo.com/email/settings/autofill';
const MAIL_163_URL = 'https://mail.163.com/';
const MAIL_QQ_URL = 'https://mail.qq.com/';

const NODES = {
  1: { id: 'open-chatgpt', title: '打开 ChatGPT 官网' },
  2: { id: 'submit-signup-email', title: '提交注册邮箱' },
  3: { id: 'fill-password', title: '填写密码' },
  4: { id: 'fetch-signup-code', title: '获取邮箱验证码' },
  5: { id: 'fill-profile', title: '填写个人信息' },
  6: { id: 'wait-registration-success', title: '注册成功' },
};

let config = {
  receiveMailType: '163',
  password: '',
  totalRuns: 1,
};

let state = {
  status: 'idle',
  currentStep: 0,
  currentRun: 0,
  results: [],
  duckEmail: '',
};

let pauseResolve = null;
let continueResolve = null;
const logs = [];

// 保存认证标签页 ID（ChatGPT 注册过程中会跳转到 auth0.openai.com）
let authTabId = null;

function addLog(message, type = 'info') {
  const timestamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const logEntry = { timestamp, message, type };
  logs.push(logEntry);
  if (logs.length > 500) logs.splice(0, logs.length - 500);
  console.log(`[${timestamp}] ${message}`);
  chrome.runtime.sendMessage({ type: 'LOG_UPDATE', data: logEntry }).catch(() => {});
}

function notifyStatus() {
  chrome.runtime.sendMessage({ type: 'STATUS_UPDATE', data: state }).catch(() => {});
}

function notifyStep(step) {
  state.currentStep = step;
  chrome.runtime.sendMessage({ type: 'STEP_UPDATE', data: { step } }).catch(() => {});
  notifyStatus();
}

function notifyResult(result) {
  chrome.runtime.sendMessage({ type: 'RESULT_UPDATE', data: result }).catch(() => {});
}

// 标签页管理
async function getTabId(urlPart) {
  // 优先使用保存的认证标签页 ID
  if (authTabId) {
    try {
      const tab = await chrome.tabs.get(authTabId);
      if (tab?.url) {
        const matchAuth = urlPart.includes('chatgpt') || urlPart.includes('openai');
        const tabIsAuth = tab.url.includes('chatgpt.com') || tab.url.includes('openai.com');
        if (matchAuth && tabIsAuth) return authTabId;
        if (tabMatchesUrlPart(tab.url, urlPart)) return authTabId;
      }
    } catch (e) {}
  }
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.url && tabMatchesUrlPart(tab.url, urlPart)) return tab.id;
    // 搜索 chatgpt 时也匹配 auth 域名
    if (urlPart.includes('chatgpt') && tab.url && (tab.url.includes('openai.com') || tab.url.includes('chatgpt.com'))) {
      return tab.id;
    }
  }
  return null;
}

function tabMatchesUrlPart(tabUrl, urlPart) {
  const url = String(tabUrl || '');
  const part = String(urlPart || '');
  // QQ 邮箱会在 mail.qq.com 和 wx.mail.qq.com 之间切换，两个域名都算同一个接收邮箱。
  if (part.includes('mail.qq.com')) {
    return url.includes('mail.qq.com') || url.includes('wx.mail.qq.com');
  }
  return url.includes(part);
}

async function openTab(url, urlPart) {
  let tabId = await getTabId(urlPart);
  if (tabId) {
    await chrome.tabs.update(tabId, { active: true, url });
  } else {
    const tab = await chrome.tabs.create({ url, active: true });
    tabId = tab.id;
  }
  await waitForTab(tabId);
  return tabId;
}

async function waitForTab(tabId, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === 'complete') { resolve(tab); return; }
        if (Date.now() - start > timeout) { reject(new Error('加载超时')); return; }
        setTimeout(check, 500);
      } catch (e) { reject(e); }
    };
    check();
  });
}

async function injectContentScripts(tabId, urlPart) {
  const baseScripts = ['content/utils.js', 'content/operation-delay.js'];
  let pageScripts = [];
  if (urlPart.includes('chatgpt.com') || urlPart.includes('openai.com')) {
    pageScripts = ['content/openai-auth.js'];
  } else if (urlPart.includes('mail.163.com')) {
    pageScripts = ['content/mail-163.js'];
  } else if (urlPart.includes('mail.qq.com') || urlPart.includes('wx.mail.qq.com')) {
    pageScripts = ['content/qq-mail.js'];
  } else if (urlPart.includes('duckduckgo.com')) {
    pageScripts = ['content/duck-mail.js'];
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [...baseScripts, ...pageScripts] });
  } catch (e) {}
}

async function ensureContentScriptReady(tabId, urlPart, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const result = await new Promise((resolve, reject) => {
        chrome.tabs.sendMessage(tabId, { type: 'PING' }, (res) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(res);
        });
      });
      if (result?.ok) return true;
    } catch (e) {}
    await injectContentScripts(tabId, urlPart);
    await pauseAwareDelay(1500);
  }
  return false;
}

async function sendToTab(urlPart, message, timeout = 60000) {
  const start = Date.now();
  let lastError = null;
  
  while (Date.now() - start < timeout) {
    let tabId = await getTabId(urlPart);
    if (!tabId) {
      if (urlPart.includes('chatgpt') || urlPart.includes('openai')) {
        if (authTabId) {
          tabId = authTabId;
        } else {
          const tabs = await chrome.tabs.query({});
          const chatTab = tabs.find(t => t.url && (t.url.includes('chatgpt.com') || t.url.includes('openai.com')));
          if (chatTab) {
            tabId = chatTab.id;
            authTabId = tabId;
          }
        }
      }
      if (!tabId) throw new Error(`未找到页面: ${urlPart}`);
      await chrome.tabs.update(tabId, { active: true });
      await waitForTab(tabId);
      await pauseAwareDelay(2000);
    }
    
    try {
      const targetUrlPart = (urlPart.includes('chatgpt') || urlPart.includes('openai')) ? 'chatgpt.com' : urlPart;
      await ensureContentScriptReady(tabId, targetUrlPart, 5000);
      
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('超时')), Math.min(30000, timeout - (Date.now() - start)));
        
        chrome.tabs.sendMessage(tabId, message, (res) => {
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(res);
        });
      });
      
      return result;
    } catch (err) {
      lastError = err;
      const msg = err.message || '';
      if (/超时|back\/forward cache|message channel is closed|Receiving end does not exist|port closed|A listener indicated an asynchronous response/i.test(msg)) {
        console.log('[重试] 等待页面稳定后重试...');
        await pauseAwareDelay(3000);
        continue;
      }
      throw err;
    }
  }
  
  throw lastError || new Error('超时');
}

// 暂停控制
async function checkPaused() {
  if (state.status === 'paused') {
    addLog('已暂停，等待继续...', 'warn');
    await new Promise(r => { pauseResolve = r; });
    addLog('已继续', 'ok');
  }
}

async function pauseAwareDelay(ms) {
  let remaining = Math.max(0, Number(ms) || 0);
  while (remaining > 0) {
    await checkStopped();
    await checkPaused();
    const slice = Math.min(remaining, 250);
    const startedAt = Date.now();
    await new Promise(r => setTimeout(r, slice));
    // 暂停时不继续消耗等待时间，避免点暂停后后台等待直接跑完。
    if (state.status !== 'paused') {
      remaining -= Date.now() - startedAt;
    }
  }
}

async function waitForContinue() {
  addLog('等待手动继续...', 'warn');
  state.waitingContinue = true;
  notifyStatus();
  await new Promise(r => { continueResolve = r; });
  state.waitingContinue = false;
  notifyStatus();
  addLog('已继续', 'ok');
}

async function checkStopped() {
  if (state.status === 'stopped') throw new Error('已停止');
}

// 关闭 ChatGPT 标签页
async function closeChatGTPTabs() {
  addLog('关闭 ChatGPT 标签页...');
  const tabs = await chrome.tabs.query({});
  let closed = 0;
  for (const tab of tabs) {
    if (tab.url && (tab.url.includes('chatgpt.com') || tab.url.includes('openai.com'))) {
      try {
        await chrome.tabs.remove(tab.id);
        closed++;
      } catch (e) {}
    }
  }
  if (closed > 0) addLog(`已关闭 ${closed} 个标签页`, 'ok');
}

// 清理 cookie 和存储
async function clearCookies() {
  addLog('正在清理 cookie 和存储...');
  
  const domains = [
    'chatgpt.com',
    'auth0.openai.com',
    'auth.openai.com',
    'chat.openai.com',
    'openai.com',
    '.openai.com',
  ];
  
  let count = 0;
  for (const domain of domains) {
    try {
      const cookies = await chrome.cookies.getAll({ domain });
      for (const cookie of cookies) {
        const url = `https://${cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain}${cookie.path}`;
        await chrome.cookies.remove({ url, name: cookie.name });
        count++;
      }
    } catch (e) {}
  }
  
  try { await chrome.storage.local.clear(); } catch (e) {}
  try { await chrome.storage.session.clear(); } catch (e) {}
  
  addLog(`已清理 ${count} 个 cookie`, 'ok');
}

// 获取 Duck 邮箱
async function fetchDuckEmail() {
  addLog('正在打开 Duck 邮箱页面...');
  await openTab(DUCK_URL, 'duckduckgo.com');
  await pauseAwareDelay(2000);
  await checkPaused();
  
  addLog('正在读取 Duck 邮箱...');
  const result = await sendToTab('duckduckgo.com', { type: 'FETCH_DUCK_EMAIL' });
  
  if (result?.error) throw new Error(result.error);
  if (!result?.email) throw new Error('未读取到邮箱');
  
  state.duckEmail = result.email;
  addLog(`Duck 邮箱: ${result.email}`, 'ok');
  notifyStatus();
  return result.email;
}

// 打开接收邮箱
async function openReceiveMailbox() {
  const type = config.receiveMailType;
  const url = type === 'qq' ? MAIL_QQ_URL : MAIL_163_URL;
  const name = type === 'qq' ? 'QQ 邮箱' : '163 邮箱';
  const urlPart = type === 'qq' ? 'mail.qq.com' : 'mail.163.com';
  
  addLog(`正在打开 ${name}...`);
  await openTab(url, urlPart);
  addLog(`${name} 已打开`, 'ok');
}

// 执行步骤
async function executeStep(step) {
  await checkPaused();
  await checkStopped();
  
  const node = NODES[step];
  addLog(`步骤 ${step}: ${node.title}`);
  notifyStep(step);
  
  switch (step) {
    case 1: await step1(); break;
    case 2: await step2(); break;
    case 3: await step3(); break;
    case 4: await step4(); break;
    case 5: await step5(); break;
    case 6: await step6(); break;
  }
  
  addLog(`步骤 ${step} 完成`, 'ok');
}

// 步骤 1: 打开 ChatGPT
async function step1() {
  addLog('正在打开 ChatGPT 主页...');
  const tabId = await openTab(CHATGPT_HOME_URL, 'chatgpt.com');
  authTabId = tabId;
  await pauseAwareDelay(3000);
  await checkPaused();
  // 清除 localStorage 防止自动跳转到 /auth/login
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => { try { localStorage.clear(); } catch(e) {} }
    });
  } catch (e) {}
  addLog('ChatGPT 主页已打开');
  addLog(`标签页 ID: ${tabId}`, 'info');
}

// 步骤 2: 提交邮箱
async function step2() {
  if (!state.duckEmail) throw new Error('未获取 Duck 邮箱');
  addLog(`提交邮箱: ${state.duckEmail}`);
  
  // 使用主插件的方式提交邮箱（会自动检测页面状态）
  const result = await sendToTab('chatgpt.com', {
    type: 'EXECUTE_NODE',
    nodeId: 'submit-signup-email',
    payload: { email: state.duckEmail },
  });
  
  if (result?.error) throw new Error(result.error);
  
  // 等待页面导航完成
  await pauseAwareDelay(3000);
}

// 步骤 3: 填写密码
async function step3() {
  if (!config.password) throw new Error('未设置密码');
  
  // 等待页面稳定
  await pauseAwareDelay(2000);
  await checkPaused();
  
  // 检查当前页面是否需要填写密码
  if (!authTabId) throw new Error('未找到认证页面');
  
  // 获取页面内容来判断状态
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: authTabId },
      func: () => {
        const url = location.href;
        const hasPasswordInput = !!document.querySelector('input[type="password"]');
        const hasCodeInput = !!document.querySelector('input[name="code"], input[autocomplete="one-time-code"]');
        const hasProfileInput = !!document.querySelector('input[name="firstName"]');
        return { url, hasPasswordInput, hasCodeInput, hasProfileInput };
      }
    });
    
    const pageState = results[0]?.result;
    
    // 如果已经有验证码输入框或个人信息输入框，跳过密码步骤
    if (pageState?.hasCodeInput || pageState?.hasProfileInput) {
      addLog('页面已跳过密码页，继续...', 'warn');
      return;
    }
    
    // 如果没有密码输入框，也跳过
    if (!pageState?.hasPasswordInput) {
      addLog('密码页不存在，跳过...', 'warn');
      return;
    }
  } catch (e) {
    addLog('检查页面状态失败，尝试继续...', 'warn');
  }
  
  // 使用主插件的方式填写密码
  const result = await sendToTab('chatgpt.com', {
    type: 'EXECUTE_NODE',
    nodeId: 'fill-password',
    payload: { password: config.password, email: state.duckEmail },
  });
  
  if (result?.error) {
    addLog(`密码填写可能失败: ${result.error}`, 'warn');
  }
  
  // 等待页面导航完成
  await pauseAwareDelay(3000);
}

// 步骤 4: 获取验证码
async function step4() {
  // 打开接收邮箱
  await openReceiveMailbox();
  await pauseAwareDelay(3000);
  await checkPaused();
  
  addLog('等待验证码...');
  const urlPart = config.receiveMailType === 'qq' ? 'mail.qq.com' : 'mail.163.com';
  
  const res = await sendToTab(urlPart, {
    type: 'POLL_EMAIL',
    payload: {
      maxAttempts: 6,
      intervalMs: 5000,
      senderFilters: ['openai', 'chatgpt'],
      subjectFilters: ['verification', 'code'],
    },
  });
  
  if (res?.error) throw new Error(res.error);
  if (!res?.code) throw new Error('未获取到验证码');
  
  addLog(`验证码: ${res.code}`, 'ok');
  
  // 切回认证标签页
  addLog('正在切换回认证页面...');
  let targetTabId = authTabId;
  if (!targetTabId) {
    const tabs = await chrome.tabs.query({});
    const authTab = tabs.find(t => t.url && (t.url.includes('chatgpt.com') || t.url.includes('openai.com')));
    if (!authTab) throw new Error('认证页面已关闭');
    targetTabId = authTab.id;
    authTabId = targetTabId;
  }
  await chrome.tabs.update(targetTabId, { active: true });
  await waitForTab(targetTabId);
  await pauseAwareDelay(2000);
  await checkPaused();
  addLog('已切换回认证页面');
  
  // 直接在页面内填写验证码（绕过 content script 消息通道）
  addLog(`正在填写验证码: ${res.code}...`);
  const fillResult = await fillCodeOnPage(targetTabId, res.code);
  if (fillResult?.error) addLog(`填写方式1失败，尝试方式2...`, 'warn');
  
  // 如果 executeScript 方式失败，回退到 content script 方式
  if (fillResult?.error) {
    const submit = await sendToTab('chatgpt.com', {
      type: 'FILL_CODE',
      step: 4,
      payload: { code: res.code },
    });
    if (submit?.error) throw new Error(submit.error);
  }
  
  await pauseAwareDelay(3000);
}

// 直接填写验证码（绕过 content script 消息通道，更可靠）
async function fillCodeOnPage(tabId, code) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: async (verificationCode) => {
        function waitForEl(selector, timeout) {
          return new Promise((resolve, reject) => {
            const el = document.querySelector(selector);
            if (el) { resolve(el); return; }
            const observer = new MutationObserver(() => {
              const found = document.querySelector(selector);
              if (found) { observer.disconnect(); resolve(found); }
            });
            observer.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { observer.disconnect(); reject(); }, timeout);
          });
        }
        
        // 等待验证码输入框出现（最多 15 秒）
        const target = await Promise.race([
          waitForEl('input[name="code"], input[autocomplete="one-time-code"], input[inputmode="numeric"]', 15000).then(el => ({ type: 'single', element: el })),
          new Promise((resolve, reject) => {
            const check = () => {
              const inputs = document.querySelectorAll('input[type="text"][maxlength="1"], input[type="tel"][maxlength="1"]');
              if (inputs.length >= 6) resolve({ type: 'split', elements: inputs });
              else setTimeout(check, 200);
            };
            check();
            setTimeout(() => reject(), 15000);
          }),
        ]).catch(() => null);
        
        if (!target) return { error: '未找到验证码输入框' };
        
        if (target.type === 'single') {
          const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (nativeSetter) {
            nativeSetter.call(target.element, verificationCode);
          } else {
            target.element.value = verificationCode;
          }
          target.element.dispatchEvent(new Event('input', { bubbles: true }));
          target.element.dispatchEvent(new Event('change', { bubbles: true }));
          
          // 找提交按钮
          const submitBtn = target.element.closest('form')?.querySelector('button[type="submit"]')
            || [...document.querySelectorAll('button')].find(b => /continue|继续|确认|submit|验证/i.test(b.textContent));
          if (submitBtn) {
            setTimeout(() => submitBtn.click(), 200);
          }
          return { success: true, type: 'single' };
        }
        
        if (target.type === 'split') {
          const inputs = Array.from(target.elements).slice(0, 6);
          inputs.forEach((input, i) => {
            const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
            if (nativeSetter) {
              nativeSetter.call(input, verificationCode[i]);
            } else {
              input.value = verificationCode[i];
            }
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new KeyboardEvent('keyup', { key: verificationCode[i], bubbles: true }));
          });
          return { success: true, type: 'split' };
        }
        
        return { error: '不支持的输入框类型' };
      },
      args: [code],
    });
    
    const result = results[0]?.result;
    if (result?.success) {
      addLog(`验证码已填写（${result.type === 'split' ? '分格输入' : '单输入框'}）`, 'ok');
      return { success: true };
    }
    return { error: result?.error || '填写验证码失败' };
  } catch (e) {
    return { error: e.message };
  }
}

// 直接填写个人信息（绕过 content script 消息通道）
async function fillProfileOnPage(tabId, firstName, lastName) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (first, last) => {
        const fullName = `${first} ${last}`;
        
        // 等待姓名输入框出现（最多 15 秒）
        function waitForElement(selector, timeout) {
          return new Promise((resolve, reject) => {
            const el = document.querySelector(selector);
            if (el) { resolve(el); return; }
            const observer = new MutationObserver(() => {
              const found = document.querySelector(selector);
              if (found) { observer.disconnect(); resolve(found); }
            });
            observer.observe(document.body, { childList: true, subtree: true });
            setTimeout(() => { observer.disconnect(); reject(new Error('超时')); }, timeout);
          });
        }
        
        function fillInput(el, value) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(el, value);
          else el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        
        // 找姓名输入框
        return waitForElement('input[name="name"], input[placeholder*="全名"], input[autocomplete="name"], input[placeholder*="Full name"]', 15000)
          .then(nameInput => {
            fillInput(nameInput, fullName);
            // 找生日/年龄输入框
            const ageInput = document.querySelector('input[name="age"]');
            if (ageInput && ageInput.offsetParent !== null) {
              fillInput(ageInput, '25');
            } else {
              const birthdayInput = document.querySelector('input[name="birthday"]');
              if (birthdayInput) fillInput(birthdayInput, '1990-01-01');
            }
            // 找提交按钮并点击
            const submitBtn = [...document.querySelectorAll('button')].find(b =>
              /continue|继续|submit|创建|sign.up|register|完成|done/i.test(b.textContent));
            if (submitBtn) {
              setTimeout(() => submitBtn.click(), 300);
            }
            return { success: true };
          })
          .catch(err => ({ error: err.message }));
      },
      args: [firstName, lastName],
    });
    
    const result = results[0]?.result;
    if (result?.success) {
      addLog(`个人信息已填写: ${firstName} ${lastName}`, 'ok');
      return { success: true };
    }
    return { error: result?.error || '填写信息失败' };
  } catch (e) {
    return { error: e.message };
  }
}

// 步骤 5: 填写信息
async function step5() {
  const firstName = randomName();
  const lastName = randomName();
  addLog(`填写个人信息: ${firstName} ${lastName}`);
  
  const tabId = authTabId;
  if (!tabId) throw new Error('未找到认证页面');
  
  await chrome.tabs.update(tabId, { active: true });
  await pauseAwareDelay(2000);
  await checkPaused();
  
  const result = await fillProfileOnPage(tabId, firstName, lastName);
  if (result?.error) {
    addLog(`直接填写失败，尝试 content script 方式...`, 'warn');
    const csResult = await sendToTab('chatgpt.com', {
      type: 'EXECUTE_NODE',
      nodeId: 'fill-profile',
      payload: { firstName, lastName, birthDate: '1990-01-01' },
    });
    if (csResult?.error) throw new Error(csResult.error);
  }
  
  await pauseAwareDelay(3000);
}

// 步骤 6: 等待成功
async function step6() {
  await pauseAwareDelay(5000);
  await checkPaused();
  if (!authTabId) throw new Error('页面已关闭');
  try {
    const tab = await chrome.tabs.get(authTabId);
    if (tab.url.includes('/auth/login')) throw new Error('注册失败');
  } catch (e) {
    throw new Error('页面已关闭');
  }
  addLog('注册成功!', 'ok');
}

function randomName() {
  const names = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Morgan', 'Casey', 'Riley', 'Quinn'];
  return names[Math.floor(Math.random() * names.length)];
}

function randomPassword() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*';
  let pwd = '';
  for (let i = 0; i < 16; i++) pwd += chars[Math.floor(Math.random() * chars.length)];
  return pwd;
}

// 运行控制
async function startRun() {
  if (state.status === 'running') return;
  
  if (!config.password) {
    addLog('请先设置密码', 'error');
    throw new Error('请先设置密码');
  }
  
  addLog(`开始运行，共 ${config.totalRuns} 轮`);
  authTabId = null;
  state.status = 'running';
  state.currentStep = 0;
  state.currentRun = 0;
  state.results = [];
  notifyStatus();
  
  for (let run = 1; run <= config.totalRuns; run++) {
    if (state.status === 'stopped') break;
    await checkPaused();
    
    state.currentRun = run;
    addLog(`=== 第 ${run}/${config.totalRuns} 轮 ===`);
    notifyStatus();
    
    try {
      // 关闭所有 ChatGPT 标签页
      await closeChatGTPTabs();
      
      // 清理 cookie 和存储
      await clearCookies();
      
      // 等待一段时间
      addLog('等待 5 秒...');
      await pauseAwareDelay(5000);
      
      // 每轮重新获取 Duck 邮箱
      state.duckEmail = '';
      addLog('获取新的 Duck 邮箱...');
      await fetchDuckEmail();
      
      for (let step = 1; step <= 6; step++) {
        await executeStep(step);
      }
      
      state.results.push({ email: state.duckEmail, password: config.password });
      notifyResult({ email: state.duckEmail, password: config.password });
      addLog(`第 ${run} 轮完成: ${state.duckEmail}`, 'ok');
    } catch (err) {
      addLog(`第 ${run} 轮失败: ${err.message}`, 'error');
      if (state.status === 'stopped') break;
    }
    
    if (run < config.totalRuns && state.status !== 'stopped') {
      addLog('等待 10 秒后开始下一轮...');
      await pauseAwareDelay(10000);
    }
  }
  
  if (state.status !== 'stopped') state.status = 'success';
  addLog(`运行结束，完成 ${state.results.length} 轮`, state.results.length > 0 ? 'ok' : 'warn');
  notifyStatus();
}

function pauseRun() {
  if (state.status === 'running') {
    state.status = 'paused';
    addLog('已暂停', 'warn');
    notifyStatus();
  }
}

function resumeRun() {
  if (state.status === 'paused') {
    state.status = 'running';
    if (pauseResolve) { pauseResolve(); pauseResolve = null; }
    notifyStatus();
  }
}

function stopRun() {
  state.status = 'stopped';
  if (pauseResolve) { pauseResolve(); pauseResolve = null; }
  addLog('正在停止...', 'warn');
  notifyStatus();
}

function resetRun() {
  state.status = 'idle';
  state.currentStep = 0;
  state.currentRun = 0;
  state.results = [];
  notifyStatus();
}

// 消息处理
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handle = async () => {
    switch (message.type) {
      case 'SAVE_CONFIG':
        Object.assign(config, message.data);
        return { success: true };
        
      case 'FETCH_DUCK_EMAIL':
        const email = await fetchDuckEmail();
        return { email };
        
      case 'OPEN_RECEIVE_MAILBOX':
        await openReceiveMailbox();
        return { success: true };
        
      case 'START_RUN':
        await startRun();
        return { success: true };
        
      case 'PAUSE_RUN':
        pauseRun();
        return { success: true };
        
      case 'RESUME_RUN':
        resumeRun();
        return { success: true };
        
      case 'STOP_RUN':
        stopRun();
        return { success: true };
        
      case 'CONTINUE_RUN':
        if (continueResolve) { continueResolve(); continueResolve = null; }
        return { success: true };
        
      case 'RESET_RUN':
        resetRun();
        return { success: true };
        
      case 'GET_STATE':
        return { state, config };
        
      case 'GET_LOGS':
        return { logs };
        
      case 'CLEAR_LOGS':
        logs.length = 0;
        return { success: true };
        
      default:
        return { error: `未知消息: ${message.type}` };
    }
  };
  
  handle().then(sendResponse).catch(err => sendResponse({ error: err.message }));
  return true;
});

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

addLog('插件已加载');
addLog('1. 点击"获取 Duck 邮箱"读取已登录的邮箱');
addLog('2. 选择接收邮箱类型（163/QQ）');
addLog('3. 设置密码后点击开始');
