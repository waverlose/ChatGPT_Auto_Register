// content/duck-mail.js - DuckDuckGo Email Protection 页面脚本

console.log('[Duck-Mail] Content script loaded on', location.href);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'FETCH_DUCK_EMAIL') {
    fetchDuckEmail()
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }
});

async function fetchDuckEmail() {
  console.log('[Duck-Mail] 正在获取新的 Duck 邮箱...');
  
  let performWithDelay = async (metadata, operation) => await operation();
  if (window.CodexOperationDelay && window.CodexOperationDelay.performOperationWithDelay) {
    performWithDelay = window.CodexOperationDelay.performOperationWithDelay;
  }
  
  await waitForElement('button, input', 15000);
  await humanPause(1000, 2000);
  
  const readEmail = () => {
    const inputs = document.querySelectorAll('input');
    for (const input of inputs) {
      const value = input.value || input.getAttribute('value') || '';
      const match = value.match(/([a-z0-9._%+-]+@duck\.com)/i);
      if (match) return match[1].toLowerCase();
    }
    const allText = document.body.innerText;
    const textMatch = allText.match(/([a-z0-9._%+-]+@duck\.com)/i);
    if (textMatch) return textMatch[1].toLowerCase();
    return '';
  };
  
  const findGenerateBtn = () => {
    const buttons = document.querySelectorAll('button');
    for (const btn of buttons) {
      const text = (btn.textContent || '').toLowerCase();
      if (text.includes('generate') || text.includes('new') || text.includes('生成')) {
        return btn;
      }
    }
    return null;
  };
  
  const oldEmail = readEmail();
  console.log('[Duck-Mail] 当前邮箱:', oldEmail);
  
  const generateBtn = findGenerateBtn();
  if (generateBtn) {
    console.log('[Duck-Mail] 点击生成按钮...');
    await humanPause(500, 1000);
    await performWithDelay({ stepKey: 'fetch-signup-code', kind: 'click', label: 'duck-generate' }, async () => {
      simulateClick(generateBtn);
    });
    await humanPause(1500, 2500);
  }
  
  for (let i = 0; i < 30; i++) {
    const email = readEmail();
    if (email && email !== oldEmail) {
      console.log('[Duck-Mail] 新邮箱:', email);
      return { email, generated: true };
    }
    await humanPause(400, 600);
  }
  
  const currentEmail = readEmail();
  if (currentEmail) {
    console.log('[Duck-Mail] 使用现有邮箱:', currentEmail);
    return { email: currentEmail, generated: false };
  }
  
  throw new Error('未获取到 Duck 邮箱');
}
