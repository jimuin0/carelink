import { signupAnalyticsGrant } from './cookie-consent';

const key = 'carelink-campaign-v1';
const campaigns = new Map([
  ['partner01/referral/jp_owner', 'partner_owner'],
  ['partner01/referral/jp_visitor', 'partner_visitor'],
  ['shop01/qr/jp_owner', 'qr_owner'],
  ['shop01/qr/jp_visitor', 'qr_visitor'],
  ['threads/social/jp_owner', 'threads_owner'],
  ['threads/social/jp_visitor', 'threads_visitor'],
]);

// 画面を読み直した後や保存失敗後は、ストレージだけから経路を復元しない。
let attribution: { grant: object; raw: string } | null = null;

export function captureSignupSource() {
  try {
    const grant = signupAnalyticsGrant();
    if (!grant || attribution?.grant !== grant) attribution = null;
    if (!grant) return sessionStorage.removeItem(key);
    const params = new URLSearchParams(location.search);
    const parts = ['utm_source', 'utm_medium', 'utm_campaign'].map(name => params.getAll(name));
    if (parts.every(values => values.length === 0)) return;
    attribution = null;
    sessionStorage.removeItem(key);
    if (parts.some(values => values.length !== 1)) return;
    const code = campaigns.get(parts.flat().join('/'));
    if (!code) return;
    const raw = JSON.stringify({ code, time: Date.now() });
    sessionStorage.setItem(key, raw);
    attribution = { grant, raw };
  } catch { attribution = null; }
}

export function signupSourceMetadata(): { acquisition_v1?: string } {
  try {
    if (attribution && attribution.grant === signupAnalyticsGrant()
        && sessionStorage.getItem(key) === attribution.raw) {
      const { code, time } = JSON.parse(attribution.raw);
      const age = Date.now() - time;
      if (age >= 0 && age < 1800000) return { acquisition_v1: code };
    }
  } catch { /* 登録は継続する */ }
  attribution = null;
  return {};
}
