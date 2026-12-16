// 受信本文・件名・添付を取得しない。Gmail 以外で返信したときは該当受信に完了印を付ける。
const SUPPORT_QUERY = 'in:anywhere {to:support@carelink-jp.com cc:support@carelink-jp.com deliveredto:support@carelink-jp.com}';
const DONE_LABEL = 'CareLink/対応済み';
const EXEMPT_LABEL = 'CareLink/返信不要';
const DAY = 86400000;

function header(message, name) {
  const hits = message.payload.headers.filter(h => h.name.toLowerCase() === name);
  return hits.length === 1 ? hits[0].value.trim() : '';
}

function mailbox(value) {
  const match = /^(?:[^<>]*<([^<>]+)>|([^<>]+))$/.exec(value);
  const address = match && (match[1] || match[2]);
  return address && /^[^\s@,;<>]+@[^\s@,;<>]+$/.test(address) ? address.toLowerCase() : '';
}

function pendingMessages(messages, inbound, closed) {
  const replies = messages.filter(m => m.labelIds.includes('SENT') &&
    !m.labelIds.includes('DRAFT') && !m.labelIds.includes('TRASH') &&
    !m.payload.headers.some(h => h.name.toLowerCase() === 'auto-submitted' && h.value.toLowerCase() !== 'no'));
  return messages.filter(m => {
    if (!inbound.has(m.id) || m.labelIds.some(id => closed.has(id) || id === 'DRAFT')) return false;
    const sender = mailbox(header(m, 'from'));
    const mid = header(m, 'message-id');
    if (!sender || !/^<[^<>\s]+>$/.test(mid)) return true;
    // 話題の一致や既読だけでは閉じない。送信済みの直接返信を確認する。
    return !replies.some(r => Number(r.internalDate) > Number(m.internalDate) &&
      header(r, 'in-reply-to') === mid && mailbox(header(r, 'to')) === sender);
  });
}

function collectInbox(api) {
  const labels = api.Labels.list('me').labels;
  const closed = new Set(labels.filter(l => [DONE_LABEL, EXEMPT_LABEL].includes(l.name)).map(l => l.id));
  const threads = new Map();
  const pages = new Set();
  let token;
  do {
    if (pages.has(token)) throw new Error('Gmail pagination failed');
    pages.add(token);
    const page = api.Messages.list('me', { q: SUPPORT_QUERY, includeSpamTrash: true,
      maxResults: 500, ...(token ? { pageToken: token } : {}) });
    if (!page.messages && page.resultSizeEstimate !== 0) throw new Error('Gmail list incomplete');
    for (const m of page.messages || []) {
      if (!m.id || !m.threadId) throw new Error('Gmail reference missing');
      if (!threads.has(m.threadId)) threads.set(m.threadId, new Set());
      threads.get(m.threadId).add(m.id);
    }
    token = page.nextPageToken;
  } while (token);
  const pending = [];
  for (const [threadId, ids] of threads) {
    const { messages } = api.Threads.get('me', threadId, { format: 'metadata',
      metadataHeaders: ['From','To','Message-ID','In-Reply-To','Auto-Submitted'],
      fields: 'messages(id,internalDate,labelIds,payload(headers))' });
    if ([...ids].some(id => !messages.some(m => m.id === id))) throw new Error('Gmail thread incomplete');
    for (const m of messages) {
      if (!m.id || !Number.isSafeInteger(Number(m.internalDate)) || Number(m.internalDate) <= 0 ||
          !Array.isArray(m.payload.headers)) throw new Error('Invalid Gmail metadata');
      m.labelIds = m.labelIds || [];
    }
    for (const m of pendingMessages(messages, ids, closed)) pending.push({ id: m.id, at: Number(m.internalDate) });
  }
  return pending;
}

function reportOverdue(pending, now, state, post) {
  const due = pending.map(m => ({ key: 'notice.' + m.id, day: Math.floor((now - m.at) / DAY) }))
    .filter(m => m.day >= 1 && Number(state.getProperty(m.key) || 0) < m.day);
  if (due.length) {
    const counts = [1,2,3].map(n => due.filter(m => Math.min(3, m.day) === n).length);
    post('CareLink support@ 返信の確認が必要なメール（今回の通知対象）\n24時間以上48時間未満 ' +
      counts[0] + '件、48時間以上72時間未満 ' + counts[1] + '件、72時間以上 ' + counts[2] +
      '件。運営Gmailで返信履歴と対応状況を確認してください。');
    state.setProperties(Object.fromEntries(due.map(m => [m.key, String(m.day)])));
  }
  const active = new Set(pending.map(m => 'notice.' + m.id));
  for (const key of state.getKeys()) if (key.startsWith('notice.') && !active.has(key)) state.deleteProperty(key);
  return due.length;
}

function checkSupportInbox() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Inbox check already running');
  try {
    const state = PropertiesService.getScriptProperties();
    const url = state.getProperty('SUPPORT_SLACK_WEBHOOK');
    if (!/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(url)) throw new Error('Slack configuration missing');
    const api = Gmail.Users;
    const account = state.getProperty('SUPPORT_GMAIL_ACCOUNT');
    if (!account || api.getProfile('me').emailAddress !== account) throw new Error('Wrong mailbox');
    const pending = collectInbox(api);
    return reportOverdue(pending, Date.now(), state, text => {
      let response;
      try {
        response = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json',
          payload: JSON.stringify({ text }), followRedirects: false, muteHttpExceptions: true });
      } catch { throw new Error('Slack request failed'); }
      if (response.getResponseCode() !== 200 || response.getContentText().trim() !== 'ok') throw new Error('Slack did not confirm');
    });
  } finally { lock.releaseLock(); }
}

// 初回の棚卸し専用。ラベル変更・通知・通知履歴の更新を行わない。
function previewSupportInbox() {
  const expected = PropertiesService.getScriptProperties().getProperty('SUPPORT_GMAIL_ACCOUNT');
  if (!expected || Gmail.Users.getProfile('me').emailAddress !== expected) throw new Error('Wrong mailbox');
  const pending = collectInbox(Gmail.Users);
  const now = Date.now();
  const summary = [0, 0, 0, 0];
  for (const m of pending) summary[Math.max(0, Math.min(3, Math.floor((now - m.at) / DAY)))]++;
  console.log(JSON.stringify({ under24: summary[0], from24: summary[1], from48: summary[2], from72: summary[3] }));
  return summary;
}
