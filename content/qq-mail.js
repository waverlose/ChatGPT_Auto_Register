// content/qq-mail.js — QQ 邮箱验证码获取
// 注入: mail.qq.com, wx.mail.qq.com | all_frames: true

const QQ_MAIL_PREFIX = '[MultiPage:qq-mail]';
console.log(QQ_MAIL_PREFIX, '脚本已加载', location.href);

let seenCodes = new Set();

async function loadSeenCodes() {
  try {
    const data = await chrome.storage.session.get('seenCodes');
    if (data.seenCodes && Array.isArray(data.seenCodes)) {
      seenCodes = new Set(data.seenCodes);
    }
  } catch {}
}
loadSeenCodes();

async function persistSeenCodes() {
  try { await chrome.storage.session.set({ seenCodes: [...seenCodes] }); } catch {}
}

// ============================================================
// 消息处理 — QQ 邮箱列表常在 iframe，只有找到邮件列表的 frame 才回复
// ============================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'POLL_EMAIL') {
    resetStopState();
    handlePollEmail(message.step, message.payload || {}).then(result => {
      sendResponse(result);
    }).catch(err => {
      if (isStopError(err)) {
        sendResponse({ stopped: true, error: err.message });
        return;
      }
      console.error(QQ_MAIL_PREFIX, '失败:', err.message);
      // 不含邮件列表的 frame 不回复，避免抢走真正邮件列表 frame 的响应。
    });
    return true;
  }
});

// ============================================================
// 文本与验证码提取
// ============================================================

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function extractVerificationCode(text, options = {}) {
  const patterns = Array.isArray(options?.codePatterns) ? options.codePatterns : [];
  for (const p of patterns) {
    try {
      const src = String(p?.source || '').trim();
      if (!src) continue;
      const flags = String(p?.flags || '').replace(/[^dgimsuvy]/g, '');
      const m = String(text || '').match(new RegExp(src, flags));
      if (m) {
        for (let i = 1; i < m.length; i += 1) {
          if (m[i]?.trim()) return m[i].trim();
        }
        if (m[0]?.trim()) return m[0].trim();
      }
    } catch {}
  }

  const t = String(text || '');

  let m = t.match(/(?:代码为|验证码|校验码|动态码|安全码|一次性代码)[^\d]{0,30}(\d{6})/);
  if (m) return m[1];

  m = t.match(/(?:log-?in\s+code|verification\s+code|security\s+code|temporary\s+code|one-time\s+code|enter\s+this\s+code)[^0-9]{0,40}(\d{6})/i);
  if (m) return m[1];

  m = t.match(/code(?:\s+is)?[:\s]+(\d{6})/i);
  if (m) return m[1];

  m = t.match(/(?:码|code)[^\d]{0,24}(\d{6})/i);
  if (m) return m[1];

  m = t.match(/\b(\d{6})\b/);
  if (m) return m[1];

  return null;
}

// ============================================================
// QQ 邮箱 DOM 识别
// ============================================================

function isVisibleNode(node) {
  if (!node || node.hidden) return false;
  const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(node) : null;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  const rect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
  if (rect && rect.width <= 0 && rect.height <= 0) return false;
  return true;
}

function getNodeText(node) {
  return normalizeText([
    node?.getAttribute?.('aria-label'),
    node?.getAttribute?.('title'),
    node?.innerText,
    node?.textContent,
  ].filter(Boolean).join(' '));
}

function getMailTextBySelectors(item, selectors = []) {
  for (const selector of selectors) {
    const candidates = item.querySelectorAll(selector);
    for (const candidate of candidates) {
      const text = normalizeText([
        candidate.getAttribute?.('title'),
        candidate.getAttribute?.('aria-label'),
        candidate.innerText,
        candidate.textContent,
      ].filter(Boolean).join(' '));
      if (text) return text;
    }
  }
  return '';
}

function getMailSenderText(item) {
  return getMailTextBySelectors(item, [
    '[class*="sender"]',
    '[class*="from"]',
    '[class*="addr"]',
    '[class*="author"]',
    '.l',
    '.from',
    'td:nth-child(2)',
  ]);
}

function getMailSubjectText(item) {
  return getMailTextBySelectors(item, [
    '[class*="subject"]',
    '[class*="title"]',
    '[class*="mailtitle"]',
    '[data-subject]',
    '.gt',
    '.tf',
    'a[title]',
    'td:nth-child(3)',
  ]);
}

function getMailRowText(item) {
  return normalizeText([
    getMailSenderText(item),
    getMailSubjectText(item),
    getNodeText(item),
  ].filter(Boolean).join(' '));
}

function hasMailIdentity(node) {
  return Boolean(
    node.getAttribute?.('data-mailid')
    || node.getAttribute?.('mailid')
    || node.getAttribute?.('data-id')
    || node.dataset?.mailid
    || node.querySelector?.('input[name*="mail"], input[value][type="checkbox"]')
  );
}

function isLikelyMailItemNode(node) {
  if (!isVisibleNode(node)) return false;
  const text = getMailRowText(node);
  if (!text || text.length < 3 || text.length > 1200) return false;

  const tag = String(node.tagName || '').toLowerCase();
  const cls = String(node.className || '');
  const id = String(node.id || '');
  const role = String(node.getAttribute?.('role') || '');

  if (hasMailIdentity(node)) return true;
  if (/mail|list|row|item|M|F/.test(cls) && /openai|chatgpt|验证码|代码|code|verification/i.test(text)) return true;
  if (tag === 'tr' && (/mail|row|M|F/i.test(cls + id) || /openai|chatgpt|验证码|代码|code/i.test(text))) return true;
  if ((role === 'row' || role === 'listitem' || role === 'option') && /openai|chatgpt|验证码|代码|code|verification/i.test(text)) return true;

  return false;
}

function getMailItems() {
  const selectors = [
    '[data-mailid]',
    '[mailid]',
    'tr[id*="mail" i]',
    'tr[class~="M"]',
    'tr[class~="F"]',
    '.mail-list-page-item',
    '.mail-list-item',
    '.ml-item',
    '[class*="mail-item"]',
    '[class*="mailItem"]',
    '[role="row"]',
    '[role="listitem"]',
    '[role="option"]',
  ];

  const seen = new Set();
  const items = [];
  for (const selector of selectors) {
    document.querySelectorAll(selector).forEach((node) => {
      if (seen.has(node) || !isLikelyMailItemNode(node)) return;
      seen.add(node);
      items.push(node);
    });
    if (items.length > 0) break;
  }
  return items;
}

function getMailItemId(item, index = 0) {
  const candidates = [
    item.getAttribute?.('data-mailid'),
    item.getAttribute?.('mailid'),
    item.getAttribute?.('data-id'),
    item.getAttribute?.('id'),
    item.dataset?.mailid,
    item.dataset?.id,
  ].filter(Boolean);
  if (candidates.length > 0) return String(candidates[0]);
  return `${index}|${getMailRowText(item).slice(0, 240)}`;
}

function collectOpenedMailTextCandidates() {
  const texts = [];
  const seen = new Set();
  const pushText = (value) => {
    const text = normalizeText(value);
    if (!text || seen.has(text)) return;
    seen.add(text);
    texts.push(text);
  };

  const selectors = [
    '#mailContentContainer',
    '#mailContent',
    '#contentDiv',
    '#readmail_content',
    '.mail-read-page',
    '.mail-read',
    '.readmail',
    '.readMail',
    '.read-wrap',
    '.readHtml',
    '.readMsgBody',
    '.qm_con_body',
    '.mailContent',
    '.mail-content',
    '.mail_detail',
    '.mail-detail',
    '.mail-detail-content',
    '.read-content',
    '[class*="mailContent"]',
    '[class*="mail-content"]',
    '[class*="readmail"]',
    '[class*="mail_detail"]',
    '[class*="mail-detail"]',
    '[class*="read"] [class*="content"]',
    '[role="main"]',
  ];

  // QQ 正文经常换容器名，先收集具体正文容器，最后再用整页兜底。
  selectors.forEach((selector) => {
    document.querySelectorAll(selector).forEach((node) => {
      pushText(node.innerText || node.textContent);
    });
  });

  document.querySelectorAll('iframe').forEach((frame) => {
    try {
      const doc = frame.contentDocument;
      pushText(doc?.body?.innerText || doc?.body?.textContent);
    } catch {
      // 跨域 iframe 不能读，跳过后继续用当前 frame 的文本。
    }
  });

  pushText(document.body?.innerText || document.body?.textContent);
  return texts.sort((a, b) => b.length - a.length);
}

function scoreOpenedMailTextCandidate(item, candidate, options = {}) {
  const text = normalizeText(candidate);
  if (!text) return -1;

  const lower = text.toLowerCase();
  const rowText = getMailRowText(item).toLowerCase();
  const subject = getMailSubjectText(item).toLowerCase();
  const sender = getMailSenderText(item).toLowerCase();
  const code = extractVerificationCode(text, { codePatterns: options.codePatterns });
  let score = 0;

  if (code) score += 1000;
  if (subject && lower.includes(subject.slice(0, 40))) score += 120;
  if (sender && lower.includes(sender.slice(0, 40))) score += 60;
  if (/openai|chatgpt|verification|验证码|代码|log-?in\s+code|temporary|enter\s+this\s+code|code/i.test(lower)) score += 60;
  if (rowText && lower.includes(rowText.slice(0, 60))) score += 40;
  score += Math.min(80, Math.floor(text.length / 50));
  return score;
}

function selectOpenedMailTextCandidate(item, candidates = [], options = {}) {
  const excludedTexts = new Set((options.excludedTexts || []).map((value) => normalizeText(value)));
  const ranked = candidates
    .filter((candidate) => !excludedTexts.has(normalizeText(candidate)))
    .map((candidate) => ({
      candidate,
      score: scoreOpenedMailTextCandidate(item, candidate, options),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => right.score - left.score);

  if (ranked.length > 0) return ranked[0].candidate;

  return candidates
    .map((candidate) => ({
      candidate,
      score: scoreOpenedMailTextCandidate(item, candidate, options),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => right.score - left.score)[0]?.candidate || '';
}

async function openMailAndGetMessageText(item, options = {}) {
  const beforeCandidates = collectOpenedMailTextCandidates();
  simulateClick(item);

  for (let i = 0; i < 28; i += 1) {
    await sleep(250);
    const candidates = collectOpenedMailTextCandidates();
    const text = selectOpenedMailTextCandidate(item, candidates, {
      codePatterns: options.codePatterns,
      excludedTexts: beforeCandidates,
    });
    if (!text) continue;
    if (extractVerificationCode(text, { codePatterns: options.codePatterns })) return text;
    if (text.length > 120 && !beforeCandidates.includes(text)) return text;
  }

  return selectOpenedMailTextCandidate(item, collectOpenedMailTextCandidates(), {
    codePatterns: options.codePatterns,
  });
}

async function returnToInbox() {
  const inbox = Array.from(document.querySelectorAll('a, button, div, span, li'))
    .find((node) => /收件箱|Inbox/i.test(normalizeText(node.getAttribute?.('title') || node.textContent)));
  if (inbox) {
    try {
      simulateClick(inbox);
      await sleep(800);
      if (getMailItems().length > 0) return true;
    } catch {}
  }

  try {
    history.back();
    await sleep(1000);
  } catch {}
  return getMailItems().length > 0;
}

async function refreshInbox() {
  const refresh = Array.from(document.querySelectorAll('a, button, div, span'))
    .find((node) => /刷新|Refresh/i.test(normalizeText(node.getAttribute?.('title') || node.getAttribute?.('aria-label') || node.textContent)));
  if (refresh) {
    simulateClick(refresh);
    return true;
  }
  return false;
}

function mailMatchesFilters(item, payload, codePatterns = []) {
  const senderFilters = Array.isArray(payload.senderFilters) ? payload.senderFilters : [];
  const subjectFilters = Array.isArray(payload.subjectFilters) ? payload.subjectFilters : [];
  const requiredKeywords = Array.isArray(payload.requiredKeywords) ? payload.requiredKeywords : [];
  const sender = getMailSenderText(item).toLowerCase();
  const subject = getMailSubjectText(item).toLowerCase();
  const text = getMailRowText(item);
  const lower = text.toLowerCase();

  const normalizedSenderFilters = senderFilters.map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);
  const normalizedSubjectFilters = subjectFilters.map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);
  const normalizedKeywords = requiredKeywords.map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);

  const senderMatch = normalizedSenderFilters.some((filter) => sender.includes(filter) || lower.includes(filter));
  const subjectMatch = normalizedSubjectFilters.some((filter) => subject.includes(filter) || lower.includes(filter));
  const keywordMatch = normalizedKeywords.some((filter) => lower.includes(filter));
  const previewCode = extractVerificationCode(text, { codePatterns });

  // QQ 列表可能只展示 OpenAI 或 ChatGPT，不一定展示英文 verification/code。
  if (senderMatch || subjectMatch || keywordMatch || previewCode) return true;
  return /openai|chatgpt/i.test(text);
}

function sortCandidateItems(items, payload, codePatterns = []) {
  return items
    .map((item, index) => {
      const text = getMailRowText(item);
      const hasCode = Boolean(extractVerificationCode(text, { codePatterns }));
      const matches = mailMatchesFilters(item, payload, codePatterns);
      let score = 1000 - index;
      if (matches) score += 500;
      if (hasCode) score += 1000;
      if (/openai/i.test(text)) score += 200;
      if (/chatgpt/i.test(text)) score += 160;
      return { item, index, score, text };
    })
    .filter((entry) => entry.score > 1000 - entry.index || /openai|chatgpt|验证码|代码|code|verification/i.test(entry.text))
    .sort((left, right) => right.score - left.score);
}

// ============================================================
// 核心：等邮件 -> 筛选候选 -> 打开正文 -> 读验证码
// ============================================================

async function handlePollEmail(step, payload) {
  const {
    codePatterns = [],
    maxAttempts = 8,
    intervalMs = 5000,
    initialWaitMs = 8000,
    excludeCodes = [],
  } = payload;
  const excludedSet = new Set(excludeCodes.filter(Boolean));

  log(`步骤 ${step}：开始获取 QQ 邮箱验证码`);

  let initialItems = [];
  for (let i = 0; i < 20; i += 1) {
    initialItems = getMailItems();
    if (initialItems.length > 0) break;
    await sleep(300);
  }
  if (initialItems.length === 0) {
    throw new Error('QQ 邮箱列表未加载，此 frame 可能不含邮件列表');
  }

  log(`步骤 ${step}：QQ 邮件列表已加载，当前 ${initialItems.length} 封`);
  log(`步骤 ${step}：等待 QQ 新邮件到达...`);
  await sleep(initialWaitMs);
  try {
    // QQ 邮箱列表不会总是自动刷新，等待后主动刷新一次再读第一封。
    const refreshed = await refreshInbox();
    if (refreshed) await sleep(1200);
  } catch {}

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfStopped();

    const items = getMailItems();
    log(`步骤 ${step}：第 ${attempt}/${maxAttempts} 次扫描 QQ 邮箱，${items.length} 封邮件`);

    const firstItem = items[0] || null;
    const rankedItems = sortCandidateItems(Array.from(items), payload, codePatterns).map((entry) => entry.item);
    const candidateItems = [firstItem, ...rankedItems].filter(Boolean);
    const seenItems = new Set();
    const candidates = candidateItems
      .filter((item) => {
        if (seenItems.has(item)) return false;
        seenItems.add(item);
        return true;
      })
      .slice(0, 5)
      .map((item) => ({ item, text: getMailRowText(item) }));
    if (candidates.length === 0) {
      log(`步骤 ${step}：当前未找到 OpenAI/ChatGPT 相关邮件`, 'info');
    }

    for (const { item, text } of candidates) {
      throwIfStopped();

      const previewCode = extractVerificationCode(text, { codePatterns });
      if (previewCode && !excludedSet.has(previewCode) && !seenCodes.has(previewCode)) {
        seenCodes.add(previewCode);
        await persistSeenCodes();
        log(`步骤 ${step}：已从 QQ 邮件列表识别验证码：${previewCode}`, 'ok');
        return { ok: true, code: previewCode, emailTimestamp: Date.now(), mailId: getMailItemId(item) };
      }

      log(`步骤 ${step}：打开 QQ 候选邮件：${text.slice(0, 60)}`);
      const bodyText = await openMailAndGetMessageText(item, { codePatterns });
      const bodyCode = extractVerificationCode(bodyText, { codePatterns });

      if (bodyCode && !excludedSet.has(bodyCode) && !seenCodes.has(bodyCode)) {
        seenCodes.add(bodyCode);
        await persistSeenCodes();
        log(`步骤 ${step}：已从 QQ 邮件正文识别验证码：${bodyCode}`, 'ok');
        return { ok: true, code: bodyCode, emailTimestamp: Date.now(), mailId: getMailItemId(item) };
      }

      if (bodyCode && seenCodes.has(bodyCode)) {
        log(`步骤 ${step}：跳过已处理过的 QQ 验证码：${bodyCode}`, 'info');
      } else if (bodyCode && excludedSet.has(bodyCode)) {
        log(`步骤 ${step}：跳过排除的 QQ 验证码：${bodyCode}`, 'info');
      } else {
        log(`步骤 ${step}：QQ 候选邮件正文未识别到验证码`, 'warn');
      }

      await returnToInbox();
    }

    if (attempt < maxAttempts) {
      try {
        const refreshed = await refreshInbox();
        if (refreshed) log(`步骤 ${step}：已刷新 QQ 收件箱`);
      } catch {}
      await sleep(intervalMs);
    }
  }

  throw new Error('未在 QQ 邮箱中识别到验证码，请确认 OpenAI 邮件在收件箱且当前页已登录');
}
