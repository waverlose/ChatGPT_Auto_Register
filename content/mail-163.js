// content/mail-163.js — Content script for 163 Mail (steps 4, 7)
// Injected on: mail.163.com
//
// DOM structure:
// Mail item: div[sign="letter"] with aria-label="你的 ChatGPT 代码为 479637 发件人 ： OpenAI ..."
// Sender: .nui-user (e.g., "OpenAI")
// Subject: span.da0 (e.g., "你的 ChatGPT 代码为 479637")
// Delete actions: hover trash icon on the row, or checkbox + toolbar delete button

const MAIL163_PREFIX = '[MultiPage:mail-163]';
const isTopFrame = window === window.top;

console.log(MAIL163_PREFIX, 'Content script loaded on', location.href, 'frame:', isTopFrame ? 'top' : 'child');

// Only operate in the top frame
if (!isTopFrame) {
  console.log(MAIL163_PREFIX, 'Skipping child frame');
} else {

// Track codes we've already seen — persisted in chrome.storage.session to survive script re-injection
let seenCodes = new Set();

async function loadSeenCodes() {
  try {
    const data = await chrome.storage.session.get('seenCodes');
    if (data.seenCodes && Array.isArray(data.seenCodes)) {
      seenCodes = new Set(data.seenCodes);
      console.log(MAIL163_PREFIX, `Loaded ${seenCodes.size} previously seen codes`);
    }
  } catch (err) {
    console.warn(MAIL163_PREFIX, 'Session storage unavailable, using in-memory seen codes:', err?.message || err);
  }
}

// Load previously seen codes on startup
loadSeenCodes();

async function persistSeenCodes() {
  try {
    await chrome.storage.session.set({ seenCodes: [...seenCodes] });
  } catch (err) {
    console.warn(MAIL163_PREFIX, 'Could not persist seen codes, continuing in-memory only:', err?.message || err);
  }
}

// ============================================================
// Message Handler (top frame only)
// ============================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'POLL_EMAIL') {
    resetStopState();
    handlePollEmail(message.step, message.payload).then(result => {
      sendResponse(result);
    }).catch(err => {
      if (isStopError(err)) {
        log(`步骤 ${message.step}：已被用户停止。`, 'warn');
        sendResponse({ stopped: true, error: err.message });
        return;
      }
      log(`步骤 ${message.step}：邮箱轮询失败：${err.message}`, 'warn');
      sendResponse({ error: err.message });
    });
    return true;
  }
});

// ============================================================
// Find mail items
// ============================================================

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeRulePatternList(patterns = []) {
  return Array.isArray(patterns) ? patterns : [];
}

function extractCodeByRulePatterns(text, patterns = []) {
  const normalizedText = String(text || '');
  for (const pattern of normalizeRulePatternList(patterns)) {
    try {
      const source = String(pattern?.source || '').trim();
      if (!source) {
        continue;
      }
      const flags = String(pattern?.flags || '').replace(/[^dgimsuvy]/g, '');
      const match = normalizedText.match(new RegExp(source, flags));
      if (!match) {
        continue;
      }
      for (let index = 1; index < match.length; index += 1) {
        const candidate = String(match[index] || '').trim();
        if (candidate) {
          return candidate;
        }
      }
      if (String(match[0] || '').trim()) {
        return String(match[0] || '').trim();
      }
    } catch (_) {
      // Ignore invalid runtime rule patterns and continue with other candidates.
    }
  }
  return null;
}

function getNetEaseMailLabel(hostname) {
  const currentHostname = String(
    hostname || (typeof location !== 'undefined' ? location.hostname : '') || ''
  ).toLowerCase();

  if (currentHostname === 'mail.126.com' || currentHostname.endsWith('.mail.126.com')) {
    return '126 邮箱';
  }
  if (currentHostname === 'webmail.vip.163.com') {
    return '163 VIP 邮箱';
  }

  return '163 邮箱';
}

function isVisibleNode(node) {
  if (!node) return false;
  if (node.hidden) return false;

  const style = typeof window.getComputedStyle === 'function'
    ? window.getComputedStyle(node)
    : null;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) {
    return false;
  }

  const rect = typeof node.getBoundingClientRect === 'function'
    ? node.getBoundingClientRect()
    : null;
  if (rect && rect.width <= 0 && rect.height <= 0) {
    return false;
  }

  return true;
}

function isLikelyMailItemNode(node) {
  if (!isVisibleNode(node)) {
    return false;
  }
  if (node.matches?.('div[sign="letter"]')) {
    return true;
  }
  if (node.querySelector?.('.nui-user, span.da0, [sign="trash"], [title="删除邮件"], [class*="subject"], [class*="sender"]')) {
    return true;
  }

  const summaryText = normalizeText(
    node.getAttribute?.('aria-label')
    || node.getAttribute?.('title')
    || node.textContent
  );
  if (!summaryText) {
    return false;
  }

  return /发件人|验证码|verification|code|log-?in/i.test(summaryText);
}

function findMailItems() {
  const selectorGroups = [
    'div[sign="letter"]',
    '[role="option"][aria-label]',
    '[role="listitem"][aria-label]',
    'tr[aria-label]',
    'li[aria-label]',
    'div[aria-label]',
  ];

  for (const selector of selectorGroups) {
    const matches = Array.from(document.querySelectorAll(selector)).filter(isLikelyMailItemNode);
    if (matches.length > 0) {
      return matches;
    }
  }

  return [];
}

function getMailTextBySelectors(item, selectors = []) {
  for (const selector of selectors) {
    const candidates = item.querySelectorAll(selector);
    for (const candidate of candidates) {
      const texts = [
        candidate.getAttribute?.('title'),
        candidate.getAttribute?.('aria-label'),
        candidate.textContent,
      ];
      for (const text of texts) {
        const normalized = normalizeText(text);
        if (normalized) {
          return normalized;
        }
      }
    }
  }
  return '';
}

function getMailSenderText(item) {
  return getMailTextBySelectors(item, [
    '.nui-user',
    '[class*="sender"]',
    '[class*="from"]',
    '[data-sender]',
  ]);
}

function getMailSubjectText(item) {
  return getMailTextBySelectors(item, [
    'span.da0',
    '[class*="subject"]',
    '[data-subject]',
    'strong',
  ]);
}

function getMailRowText(item) {
  const ariaLabel = normalizeText(item.getAttribute('aria-label'));
  const sender = getMailSenderText(item);
  const subject = getMailSubjectText(item);
  const fullText = normalizeText(item.textContent || '');
  return normalizeText([ariaLabel, sender, subject, fullText].filter(Boolean).join(' '));
}

function getMailItemId(item, index = 0) {
  const candidates = [
    item.getAttribute('id'),
    item.getAttribute('data-id'),
    item.dataset?.id,
    item.getAttribute('data-key'),
    item.getAttribute('key'),
  ].filter(Boolean);

  if (candidates.length > 0) {
    return String(candidates[0]);
  }

  return `${index}|${getMailRowText(item).slice(0, 240)}`;
}

function getCurrentMailIds(items = []) {
  const ids = new Set();
  const sourceItems = items.length > 0 ? items : findMailItems();
  sourceItems.forEach((item, index) => {
    ids.add(getMailItemId(item, index));
  });
  return ids;
}

function normalizeMinuteTimestamp(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 0;
  const date = new Date(timestamp);
  date.setSeconds(0, 0);
  return date.getTime();
}

function parseMail163Timestamp(rawText) {
  const text = normalizeText(rawText);
  if (!text) return null;

  let match = text.match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{2})/);
  if (match) {
    const [, year, month, day, hour, minute] = match;
    return new Date(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      0,
      0
    ).getTime();
  }

  match = text.match(/今天\s*(\d{1,2}):(\d{2})/);
  if (match) {
    const [, hour, minute] = match;
    const now = new Date();
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      Number(hour),
      Number(minute),
      0,
      0
    ).getTime();
  }

  match = text.match(/昨天\s*(\d{1,2}):(\d{2})/);
  if (match) {
    const [, hour, minute] = match;
    const now = new Date();
    now.setDate(now.getDate() - 1);
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      Number(hour),
      Number(minute),
      0,
      0
    ).getTime();
  }

  match = text.match(/\b(\d{1,2}):(\d{2})\b/);
  if (match) {
    const [, hour, minute] = match;
    const now = new Date();
    return new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      Number(hour),
      Number(minute),
      0,
      0
    ).getTime();
  }

  return null;
}

function isLikelyMailTimestampText(value) {
  const text = normalizeText(value);
  if (!text) {
    return false;
  }
  return /(\d{4}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2})|今天\s*\d{1,2}:\d{2}|昨天\s*\d{1,2}:\d{2}|\b\d{1,2}:\d{2}\b/.test(text);
}

function collectMailTimestampCandidates(item) {
  const candidates = [];
  const seen = new Set();
  const pushCandidate = (value) => {
    const normalized = normalizeText(value);
    if (!normalized || !isLikelyMailTimestampText(normalized) || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    candidates.push(normalized);
  };

  const priorityNodes = item.querySelectorAll('.e00, [title], [aria-label], time, [class*="time"], [class*="date"]');
  priorityNodes.forEach((node) => {
    pushCandidate(node.getAttribute?.('title'));
    pushCandidate(node.getAttribute?.('aria-label'));
    pushCandidate(node.textContent);
  });

  const textNodes = item.querySelectorAll('span, div, td, strong, b');
  textNodes.forEach((node) => {
    const text = normalizeText(node.textContent);
    if (text && text.length <= 24) {
      pushCandidate(text);
    }
  });

  pushCandidate(item.getAttribute('aria-label'));
  pushCandidate(item.getAttribute('title'));
  return candidates;
}

function getMailTimestamp(item) {
  const candidates = collectMailTimestampCandidates(item);
  for (const candidate of candidates) {
    const parsed = parseMail163Timestamp(candidate);
    if (parsed) return parsed;
  }

  return null;
}

function collectOpenedMailTextCandidates() {
  const texts = [];
  const seen = new Set();
  const pushText = (value) => {
    const normalized = normalizeText(value);
    if (!normalized || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    texts.push(normalized);
  };

  const selectors = [
    '.readHtml',
    '.readMsgBody',
    '.mailreader',
    '.mailReader',
    '.mail-view-container',
    '.mailViewContainer',
    '.mail-detail-content',
    '.mailDetailContent',
    '.reader-body',
    '.readerBody',
    '[id*="mailContent"]',
    '[id*="readmail"]',
    '[id*="mailReader"]',
    '[class*="readmail"]',
    '[class*="mailread"]',
    '[class*="mailBody"]',
    '[class*="mailbody"]',
    '[class*="mail-content"]',
    '[class*="mailContent"]',
    '[class*="mail-detail"]',
    '[class*="mailDetail"]',
    '[class*="detail"] [class*="content"]',
    '[class*="read"] [class*="content"]',
    '[role="main"]',
  ];

  selectors.forEach((selector) => {
    document.querySelectorAll(selector).forEach((node) => {
      pushText(node.innerText || node.textContent);
    });
  });

  document.querySelectorAll('iframe').forEach((frame) => {
    try {
      pushText(frame.contentDocument?.body?.innerText || frame.contentDocument?.body?.textContent);
    } catch {
      // Ignore cross-frame access errors and keep trying other candidates.
    }
  });

  pushText(document.body?.innerText || document.body?.textContent);
  return texts.sort((a, b) => b.length - a.length);
}

function scoreOpenedMailTextCandidate(item, candidate, options = {}) {
  const text = normalizeText(candidate);
  if (!text) {
    return -1;
  }

  const lower = text.toLowerCase();
  const subject = normalizeText(getMailSubjectText(item)).toLowerCase();
  const sender = normalizeText(getMailSenderText(item)).toLowerCase();
  const code = extractVerificationCode(text, { codePatterns: options.codePatterns });
  let score = 0;

  if (code) {
    score += 1000;
  }
  if (subject && lower.includes(subject)) {
    score += 120;
  }
  if (sender && lower.includes(sender)) {
    score += 60;
  }
  if (/verification|验证码|log-?in\s+code|temporary|enter\s+this\s+code|code/i.test(lower)) {
    score += 40;
  }

  score += Math.min(80, Math.floor(text.length / 40));
  return score;
}

function selectOpenedMailTextCandidate(item, candidates = [], options = {}) {
  const excludedSet = new Set((options.excludedTexts || []).map((value) => normalizeText(value)));
  const allowExcludedFallback = options.allowExcludedFallback !== false;
  const rankCandidates = (source) => source
    .map((candidate) => ({
      candidate,
      normalized: normalizeText(candidate),
      score: scoreOpenedMailTextCandidate(item, candidate, options),
      hasCode: Boolean(extractVerificationCode(candidate, { codePatterns: options.codePatterns })),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => right.score - left.score);

  const nonExcludedCandidates = candidates.filter((candidate) => !excludedSet.has(normalizeText(candidate)));
  const preferredRanked = rankCandidates(nonExcludedCandidates);
  if (preferredRanked.length > 0) {
    return preferredRanked[0].candidate;
  }

  const excludedCodeCandidates = candidates.filter((candidate) => (
    excludedSet.has(normalizeText(candidate))
    && Boolean(extractVerificationCode(candidate, { codePatterns: options.codePatterns }))
  ));
  const excludedCodeRanked = rankCandidates(excludedCodeCandidates);
  if (excludedCodeRanked.length > 0) {
    return excludedCodeRanked[0].candidate;
  }

  if (!allowExcludedFallback) {
    return '';
  }

  const fallbackRanked = rankCandidates(candidates);
  return fallbackRanked[0]?.candidate || '';
}

function readOpenedMailText(item, options = {}) {
  const candidates = collectOpenedMailTextCandidates();
  return selectOpenedMailTextCandidate(item, candidates, options);
}

async function returnToInbox() {
  const inboxLink = document.querySelector('.nui-tree-item-text[title="收件箱"], [title="收件箱"]');
  if (inboxLink) {
    if (typeof simulateClick === 'function') {
      simulateClick(inboxLink);
    } else {
      inboxLink.click();
    }
  }

  for (let i = 0; i < 20; i += 1) {
    if (findMailItems().length > 0) {
      return true;
    }
    await sleep(250);
  }

  return false;
}

async function openMailAndGetMessageText(item, options = {}) {
  const beforeCandidates = collectOpenedMailTextCandidates();
  const beforeText = selectOpenedMailTextCandidate(item, beforeCandidates, {
    codePatterns: options.codePatterns,
  });
  if (typeof simulateClick === 'function') {
    simulateClick(item);
  } else {
    item.click();
  }

  let openedText = '';
  for (let i = 0; i < 24; i += 1) {
    await sleep(250);
    const candidate = readOpenedMailText(item, {
      codePatterns: options.codePatterns,
      excludedTexts: beforeCandidates,
      allowExcludedFallback: false,
    });
    if (!candidate) {
      continue;
    }
    openedText = candidate;
    if (extractVerificationCode(candidate, { codePatterns: options.codePatterns })) {
      break;
    }
    if (candidate !== beforeText && candidate.length > beforeText.length + 24) {
      break;
    }
  }

  await returnToInbox();
  return openedText;
}

function scheduleEmailCleanup(item, step) {
  setTimeout(() => {
    Promise.resolve(deleteEmail(item, step)).catch(() => {
      // Cleanup is best effort only and must never affect the main verification flow.
    });
  }, 0);
}

function isUnreadMailItem(item) {
  const markerText = normalizeText([
    item.getAttribute?.('aria-label'),
    item.getAttribute?.('title'),
    item.getAttribute?.('class'),
    item.getAttribute?.('read'),
    item.getAttribute?.('isread'),
    item.getAttribute?.('data-read'),
    item.getAttribute?.('data-unread'),
    item.getAttribute?.('data-status'),
    item.getAttribute?.('status'),
    item.querySelector?.('[title*="未读"], [aria-label*="未读"], [class*="unread"], [class*="Unread"], [class*="new"], [class*="bold"], .nui-ico-unread, b, strong')?.textContent,
  ].filter(Boolean).join(' '));

  if (/未读|unread|newmail|new-mail|bold|isread["'=:\s-]*false|read["'=:\s-]*false/i.test(markerText)) {
    return true;
  }

  const subject = item.querySelector?.('span.da0, [class*="subject"], [data-subject], strong, b');
  const style = subject && typeof window.getComputedStyle === 'function'
    ? window.getComputedStyle(subject)
    : null;
  const weight = Number(style?.fontWeight || 0);
  // 163 未读邮件常用加粗样式，但不一定有稳定 class。
  return Number.isFinite(weight) && weight >= 600;
}

function getMailItemsToOpen() {
  const allItems = findMailItems();
  const unreadItems = allItems.filter(isUnreadMailItem);
  // 163 的未读标记不稳定，识别不到未读时也必须打开第一封邮件读取正文。
  return {
    allItems,
    unreadItems,
    itemsToOpen: unreadItems.length > 0 ? unreadItems : allItems.slice(0, 1),
  };
}

// ============================================================
// Email Polling
// ============================================================

async function handlePollEmail(step, payload) {
  const {
    codePatterns = [],
    maxAttempts = 8,
    intervalMs = 5000,
    initialWaitMs = 5000,
    excludeCodes = [],
  } = payload;
  const excludedCodeSet = new Set(excludeCodes.filter(Boolean));
  const mailLabel = getNetEaseMailLabel();

  log(`步骤 ${step}：开始读取 ${mailLabel} 未读邮件（最多 ${maxAttempts} 次）`);

  // 确保在收件箱
  try {
    const inboxLink = await waitForElement('.nui-tree-item-text[title="收件箱"]', 5000);
    inboxLink.click();
    log(`步骤 ${step}：已点击收件箱`);
  } catch {}

  // 等待邮件列表加载
  log(`步骤 ${step}：正在等待邮件列表加载...`);
  let initialItems = [];
  for (let i = 0; i < 20; i++) {
    initialItems = findMailItems();
    if (initialItems.length > 0) break;
    await sleep(300);
  }

  if (initialItems.length === 0) {
    await refreshInbox();
    await sleep(1200);
    initialItems = findMailItems();
  }

  if (initialItems.length === 0) {
    throw new Error(`${mailLabel}列表未加载完成，请确认当前已打开收件箱。`);
  }

  log(`步骤 ${step}：等待 ${mailLabel} 新邮件到达...`);
  await sleep(initialWaitMs);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfStopped();
    log(`步骤 ${step}：刷新 ${mailLabel}，第 ${attempt}/${maxAttempts} 次`);

    await refreshInbox();
    await sleep(1500);

    const { allItems, unreadItems, itemsToOpen } = getMailItemsToOpen();
    if (allItems.length === 0) {
      log(`步骤 ${step}：收件箱为空或列表未加载，继续等待...`, 'info');
      if (attempt < maxAttempts) await sleep(intervalMs);
      continue;
    }

    if (unreadItems.length === 0) {
      log(`步骤 ${step}：未识别到未读标记，改为打开第一封邮件读取正文。`, 'warn');
    }

    for (let index = 0; index < itemsToOpen.length; index += 1) {
      const matchedItem = itemsToOpen[index];
      const matchedSubject = getMailSubjectText(matchedItem) || getMailRowText(matchedItem);
      const matchedMailId = getMailItemId(matchedItem, index);

      log(`步骤 ${step}：打开${unreadItems.length > 0 ? '未读' : '第一封'}邮件：${matchedSubject.slice(0, 40)}，等待正文加载...`);
      const openedText = await openMailAndGetMessageText(matchedItem, { codePatterns });
      const code = extractVerificationCode(openedText, { codePatterns });

      if (!code) {
        log(`步骤 ${step}：邮件正文未识别到验证码。`, 'warn');
        continue;
      }

      if (excludedCodeSet.has(code)) {
        log(`步骤 ${step}：跳过排除的验证码：${code}`, 'info');
        continue;
      }

      if (seenCodes.has(code)) {
        log(`步骤 ${step}：跳过已处理过的验证码：${code}`, 'info');
        continue;
      }

      seenCodes.add(code);
      persistSeenCodes();
      log(`步骤 ${step}：已从邮件正文识别验证码：${code}`, 'ok');
      scheduleEmailCleanup(matchedItem, step);
      return {
        ok: true,
        code,
        emailTimestamp: Date.now(),
        mailId: matchedMailId,
      };
    }

    if (attempt < maxAttempts) await sleep(intervalMs);
  }

  throw new Error(
    `${(maxAttempts * intervalMs / 1000).toFixed(0)} 秒后仍未在 ${mailLabel}邮件正文中识别到验证码。` +
    '请手动检查收件箱第一封邮件是否为验证码邮件。'
  );
}

// ============================================================
// Delete Email via Hover Trash / Toolbar Fallback
// ============================================================

async function deleteEmail(item, step) {
  try {
    log(`步骤 ${step}：正在删除邮件...`);

    // Strategy 1: Click the trash icon inside the mail item
    item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    item.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await sleep(300);

    const trashIcon = item.querySelector('[sign="trash"], .nui-ico-delete, [title="删除邮件"]');
    if (trashIcon) {
      trashIcon.click();
      log(`步骤 ${step}：已点击删除图标`, 'ok');
      await sleep(1000);

      // Check if item disappeared
      const stillExists = document.getElementById(item.id);
      if (!stillExists || stillExists.style.display === 'none') {
        log(`步骤 ${step}：邮件已成功删除`);
      } else {
        log(`步骤 ${step}：邮件可能尚未删除，列表中仍可见`, 'warn');
      }
      return;
    }

    // Strategy 2: Select checkbox then click toolbar delete button
    log(`步骤 ${step}：未找到删除图标，尝试使用复选框加工具栏删除...`);
    const checkbox = item.querySelector('[sign="checkbox"], .nui-chk');
    if (checkbox) {
      checkbox.click();
      await sleep(300);

      const toolbarBtns = document.querySelectorAll('.nui-btn .nui-btn-text');
      for (const btn of toolbarBtns) {
        if (btn.textContent.replace(/\s/g, '').includes('删除')) {
          btn.closest('.nui-btn').click();
          log(`步骤 ${step}：已点击工具栏删除`, 'ok');
          await sleep(1000);
          return;
        }
      }
    }

    log(`步骤 ${step}：无法删除邮件（未找到删除按钮）`, 'warn');
  } catch (err) {
    // Ignore tab editing errors - not critical
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('tabs cannot be edited') || msg.includes('dragging')) {
      log(`步骤 ${step}：跳过删除（标签页状态不稳定）`, 'info');
      return;
    }
    log(`步骤 ${step}：删除邮件失败：${err.message}`, 'warn');
  }
}

// ============================================================
// Inbox Refresh
// ============================================================

async function refreshInbox() {
  // Try toolbar "刷 新" button
  const toolbarBtns = document.querySelectorAll('.nui-btn .nui-btn-text');
  for (const btn of toolbarBtns) {
    if (btn.textContent.replace(/\s/g, '') === '刷新') {
      btn.closest('.nui-btn').click();
      console.log(MAIL163_PREFIX, 'Clicked "刷新" button');
      await sleep(800);
      return;
    }
  }

  // Fallback: click sidebar "收 信"
  const shouXinBtns = document.querySelectorAll('.ra0');
  for (const btn of shouXinBtns) {
    if (btn.textContent.replace(/\s/g, '').includes('收信')) {
      btn.click();
      console.log(MAIL163_PREFIX, 'Clicked "收信" button');
      await sleep(800);
      return;
    }
  }

  console.log(MAIL163_PREFIX, 'Could not find refresh button');
}

// ============================================================
// Verification Code Extraction
// ============================================================

function extractVerificationCode(text, options = {}) {
  const matchedByRule = extractCodeByRulePatterns(text, options?.codePatterns);
  if (matchedByRule) {
    return matchedByRule;
  }
  const matchCn = text.match(/(?:代码为|验证码[^0-9]*?)[\s：:]*(\d{6})/);
  if (matchCn) return matchCn[1];

  const matchLoginCode = text.match(/(?:log-?in\s+code|enter\s+this\s+code)[^0-9]{0,24}(\d{6})/i);
  if (matchLoginCode) return matchLoginCode[1];

  const matchEn = text.match(/code[:\s]+is[:\s]+(\d{6})|code[:\s]+(\d{6})/i);
  if (matchEn) return matchEn[1] || matchEn[2];

  // 优先匹配 "验证码" 附近的6位数字，避免匹配日期等其他数字
  const matchNearCode = text.match(/(?:码|code)[^\d]{0,20}(\d{6})/i);
  if (matchNearCode) return matchNearCode[1];

  // 最后才匹配独立的6位数字
  const match6 = text.match(/\b(\d{6})\b/);
  if (match6) return match6[1];

  return null;
}

} // end of isTopFrame else block
