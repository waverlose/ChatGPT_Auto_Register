// content/auth.js - ChatGPT 注册页面内容脚本

(function() {
  'use strict';
  
  const PREFIX = '[ChatGPT-Register]';
  
  console.log(PREFIX, 'Content script loaded on', location.href);
  
  // 获取操作延迟函数
  const getPerformWithDelay = () => {
    if (window.CodexOperationDelay && window.CodexOperationDelay.performOperationWithDelay) {
      return window.CodexOperationDelay.performOperationWithDelay;
    }
    return async (metadata, operation) => await operation();
  };
  
  // 设置输入值（使用原生 setter）
  function setInputValue(input, value) {
    try {
      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      )?.set;
      if (nativeInputValueSetter) {
        nativeInputValueSetter.call(input, value);
      } else {
        input.value = value;
      }
    } catch {
      input.value = value;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  
  // 消息处理
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    console.log(PREFIX, 'Received message:', message.type);
    
    const handleAsync = async () => {
      const performWithDelay = getPerformWithDelay();
      
      switch (message.type) {
        case 'CLICK_SIGNUP':
          return await handleClickSignup(performWithDelay);
        case 'SUBMIT_EMAIL':
          return await handleSubmitEmail(message.payload, performWithDelay);
        case 'FILL_PASSWORD':
          return await handleFillPassword(message.payload, performWithDelay);
        case 'FILL_CODE':
          return await handleFillCode(message.payload, performWithDelay);
        case 'FILL_PROFILE':
          return await handleFillProfile(message.payload, performWithDelay);
        default:
          throw new Error(`未知消息类型: ${message.type}`);
      }
    };
    
    handleAsync()
      .then(sendResponse)
      .catch(err => sendResponse({ error: err.message }));
    
    return true;
  });
  
  // 点击注册按钮
  async function handleClickSignup(performWithDelay) {
    console.log(PREFIX, '点击注册按钮');
    
    if (window.location.href.includes('/auth/')) {
      console.log(PREFIX, '已在登录/注册页');
      return { success: true };
    }
    
    await humanPause(500, 1000);
    
    const buttonSelectors = [
      'a[href*="/auth/"]',
      'button[data-testid*="login"]',
      'button[data-testid*="signup"]',
    ];
    
    for (const selector of buttonSelectors) {
      try {
        const btn = document.querySelector(selector);
        if (btn) {
          console.log(PREFIX, '找到按钮:', selector);
          await performWithDelay({ stepKey: 'open-chatgpt', kind: 'click', label: 'signup-button' }, async () => {
            simulateClick(btn);
          });
          await humanPause(1000, 2000);
          return { success: true };
        }
      } catch (e) {}
    }
    
    const allElements = document.querySelectorAll('a, button');
    for (const el of allElements) {
      const text = (el.textContent || '').toLowerCase().trim();
      const href = el.getAttribute('href') || '';
      
      if (href.includes('/auth/') || 
          text.includes('log in') || 
          text.includes('sign up') ||
          text.includes('get started') ||
          text.includes('try')) {
        console.log(PREFIX, '找到按钮:', text || href);
        await performWithDelay({ stepKey: 'open-chatgpt', kind: 'click', label: 'signup-button' }, async () => {
          simulateClick(el);
        });
        await humanPause(1000, 2000);
        return { success: true };
      }
    }
    
    throw new Error('未找到注册/登录按钮');
  }
  
  // 提交邮箱
  async function handleSubmitEmail(payload, performWithDelay) {
    const { email } = payload;
    console.log(PREFIX, 'Submitting email:', email);
    
    try {
      const emailInput = await waitForElement('input[name="email"], input[type="email"], input[id*="email"]');
      await humanPause(300, 600);
      
      await performWithDelay({ stepKey: 'submit-signup-email', kind: 'input', label: 'email' }, async () => {
        setInputValue(emailInput, email);
      });
      await humanPause(400, 800);
      
      const buttons = document.querySelectorAll('button[type="submit"], button');
      for (const btn of buttons) {
        const text = (btn.textContent || '').toLowerCase();
        if (text.includes('continue') || text.includes('继续') || text.includes('next')) {
          await performWithDelay({ stepKey: 'submit-signup-email', kind: 'click', label: 'continue' }, async () => {
            simulateClick(btn);
          });
          break;
        }
      }
      await humanPause(1000, 2000);
      
      console.log(PREFIX, 'Email submitted successfully');
      return { success: true };
    } catch (err) {
      console.error(PREFIX, 'Submit email failed:', err);
      throw err;
    }
  }
  
  // 填写密码
  async function handleFillPassword(payload, performWithDelay) {
    const { password } = payload;
    console.log(PREFIX, 'Filling password');
    
    try {
      const passwordInput = await waitForElement('input[name="password"], input[type="password"]');
      await humanPause(300, 600);
      
      await performWithDelay({ stepKey: 'fill-password', kind: 'input', label: 'password' }, async () => {
        setInputValue(passwordInput, password);
      });
      await humanPause(400, 800);
      
      const buttons = document.querySelectorAll('button[type="submit"], button');
      for (const btn of buttons) {
        const text = (btn.textContent || '').toLowerCase();
        if (text.includes('continue') || text.includes('继续') || text.includes('next')) {
          await performWithDelay({ stepKey: 'fill-password', kind: 'click', label: 'continue' }, async () => {
            simulateClick(btn);
          });
          break;
        }
      }
      await humanPause(1000, 2000);
      
      console.log(PREFIX, 'Password filled successfully');
      return { success: true };
    } catch (err) {
      console.error(PREFIX, 'Fill password failed:', err);
      throw err;
    }
  }
  
  // 填写验证码
  async function handleFillCode(payload, performWithDelay) {
    const { code } = payload;
    console.log(PREFIX, 'Filling code:', code);
    
    try {
      const codeInput = await waitForElement('input[name="code"], input[type="text"], input[autocomplete="one-time-code"]');
      await humanPause(300, 600);
      
      await performWithDelay({ stepKey: 'fetch-signup-code', kind: 'input', label: 'code' }, async () => {
        setInputValue(codeInput, code);
      });
      await humanPause(400, 800);
      
      const buttons = document.querySelectorAll('button[type="submit"], button');
      for (const btn of buttons) {
        const text = (btn.textContent || '').toLowerCase();
        if (text.includes('continue') || text.includes('继续') || text.includes('next') || text.includes('verify')) {
          await performWithDelay({ stepKey: 'fetch-signup-code', kind: 'click', label: 'verify' }, async () => {
            simulateClick(btn);
          });
          break;
        }
      }
      await humanPause(1000, 2000);
      
      console.log(PREFIX, 'Code filled successfully');
      return { success: true };
    } catch (err) {
      console.error(PREFIX, 'Fill code failed:', err);
      throw err;
    }
  }
  
  // 填写个人信息
  async function handleFillProfile(payload, performWithDelay) {
    const { firstName, lastName, birthDate } = payload;
    console.log(PREFIX, 'Filling profile:', firstName, lastName);
    
    try {
      const firstNameInput = await waitForElement('input[name="firstName"], input[placeholder*="First"], input[placeholder*="名"]');
      await humanPause(300, 600);
      await performWithDelay({ stepKey: 'fill-profile', kind: 'input', label: 'firstName' }, async () => {
        setInputValue(firstNameInput, firstName);
      });
      await humanPause(300, 500);
      
      const lastNameInput = await waitForElement('input[name="lastName"], input[placeholder*="Last"], input[placeholder*="姓"]');
      await performWithDelay({ stepKey: 'fill-profile', kind: 'input', label: 'lastName' }, async () => {
        setInputValue(lastNameInput, lastName);
      });
      await humanPause(300, 500);
      
      const birthInput = document.querySelector('input[name="birthday"], input[type="date"]');
      if (birthInput && birthDate) {
        await performWithDelay({ stepKey: 'fill-profile', kind: 'input', label: 'birthday' }, async () => {
          setInputValue(birthInput, birthDate);
        });
        await humanPause(300, 500);
      }
      
      const buttons = document.querySelectorAll('button[type="submit"], button');
      for (const btn of buttons) {
        const text = (btn.textContent || '').toLowerCase();
        if (text.includes('continue') || text.includes('继续') || text.includes('next') || text.includes('create') || text.includes('submit')) {
          await performWithDelay({ stepKey: 'fill-profile', kind: 'click', label: 'submit' }, async () => {
            simulateClick(btn);
          });
          break;
        }
      }
      await humanPause(1000, 2000);
      
      console.log(PREFIX, 'Profile filled successfully');
      return { success: true };
    } catch (err) {
      console.error(PREFIX, 'Fill profile failed:', err);
      throw err;
    }
  }
  
  console.log(PREFIX, 'Content script initialized');
})();
