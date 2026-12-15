import { captureSignupSource, signupSourceMetadata } from '../signup-source';
import { COOKIE_CONSENT_STORAGE_KEY, saveCookiePreferences } from '../cookie-consent';
const key = 'carelink-campaign-v1';
const consent = (analytics: boolean) => localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify({analytics}));
const url = '/register?utm_source=threads&utm_medium=social&utm_campaign=jp_owner';
beforeEach(() => { sessionStorage.clear(); consent(true); history.replaceState(null,'',url); });
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });
test('同意・撤回・時間切れ', () => {
  jest.useFakeTimers();
  captureSignupSource();
  history.replaceState(null,'','/auth/signup');
  captureSignupSource();
  expect(signupSourceMetadata()).toEqual({acquisition_v1:'threads_owner'});
  jest.advanceTimersByTime(1800000);
  expect(signupSourceMetadata()).toEqual({});
  consent(false);
  captureSignupSource();
  expect(signupSourceMetadata()).toEqual({});
  expect(sessionStorage.getItem(key)).toBeNull();
});
test.each([url+'&utm_source=a',url+'x'])('不明・重複を拒否 %s', path => {
  history.replaceState(null,'',path);
  captureSignupSource();
  expect(signupSourceMetadata()).toEqual({});
});
test('保存異常と改変', () => {
  for (const raw of ['{', JSON.stringify({time:Date.now(),code:'other'}),JSON.stringify({time:Date.now()+60000,code:'qr_owner'})]) {
    sessionStorage.setItem(key,raw);
    expect(signupSourceMetadata()).toEqual({});
  }
  jest.spyOn(Storage.prototype,'setItem').mockImplementation(() => { throw Error(); });
  captureSignupSource();
  expect(signupSourceMetadata()).toEqual({});
});
test.each([['partner01','referral','partner'],['shop01','qr','qr'],['threads','social','threads']])('固定経路 %s だけを記録', (source, medium, prefix) => {
  for (const audience of ['owner','visitor']) {
    const params = new URLSearchParams({utm_source:source,utm_medium:medium,utm_campaign:'jp_'+audience,extra:'ignored'});
    history.replaceState(null,'','/?'+params);
    captureSignupSource();
    expect(signupSourceMetadata()).toEqual({acquisition_v1:prefix+'_'+audience});
  }
});

test.each([false, true])('分析同意の撤回を保存できない場合は未分類（削除不能 %s）', blocked => {
  captureSignupSource();
  expect(signupSourceMetadata()).toEqual({ acquisition_v1: 'threads_owner' });
  const prefs = { necessary: true, analytics: false, marketing: false } as const;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('quota'); });
  if (blocked) jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw Error('blocked'); });
  expect(saveCookiePreferences(prefs)).toBe(false);
  expect(signupSourceMetadata()).toEqual({});
  if (!blocked) expect(localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY)).toBeNull();
  jest.restoreAllMocks();
  captureSignupSource();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(saveCookiePreferences({ ...prefs, analytics: true })).toBe(true);
  captureSignupSource();
  expect(signupSourceMetadata()).toEqual({ acquisition_v1: 'threads_owner' });
});
