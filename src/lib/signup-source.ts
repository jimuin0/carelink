import { hasAnalyticsConsent } from './cookie-consent';

const key = 'carelink-campaign-v1';
const campaigns = new Map([
  ['partner01/referral/jp_owner', 'partner_owner'],
  ['partner01/referral/jp_visitor', 'partner_visitor'],
  ['shop01/qr/jp_owner', 'qr_owner'],
  ['shop01/qr/jp_visitor', 'qr_visitor'],
  ['threads/social/jp_owner', 'threads_owner'],
  ['threads/social/jp_visitor', 'threads_visitor'],
]);

// 同じタブで最後に開いた対象リンクのみ。URLそのものは保存しない。
export function captureSignupSource() {
  try {
    if (!hasAnalyticsConsent()) return sessionStorage.removeItem(key);
    const params = new URLSearchParams(location.search);
    const parts = ['utm_source', 'utm_medium', 'utm_campaign'].map(name => params.getAll(name));
    if (parts.every(values => values.length === 0)) return;
    sessionStorage.removeItem(key);
    if (parts.some(values => values.length !== 1)) return;
    const code = campaigns.get(parts.flat().join('/'));
    if (code) sessionStorage.setItem(key, JSON.stringify({ code, time: Date.now() }));
  } catch { /* 計測不能でも登録を妨げない */ }
}

export function signupSourceMetadata(): { acquisition_v1?: string } {
  try {
    if (!hasAnalyticsConsent()) return {};
    const { code, time } = JSON.parse(sessionStorage.getItem(key) || '{}');
    const age = Date.now() - time;
    if (Number.isSafeInteger(time) && age >= 0 && age < 1800000 && [...campaigns.values()].includes(code)) {
      return { acquisition_v1: code };
    }
  } catch { /* 保存できない環境や破損は未分類 */ }
  return {};
}
