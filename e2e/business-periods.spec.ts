import { managedVM } from '../scripts/managed-vm.cjs';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { approveSyntheticListing } from './listing-verification-fixture';

// This acceptance test creates synthetic data only inside the disposable CI DB.
test.beforeAll(() => {
  if (process.env.CI !== 'true' || (process.env.GITHUB_ACTIONS !== 'true' && !managedVM())
    || process.env.NEXT_PUBLIC_SUPABASE_URL !== 'https://localhost:54330'
    || process.env.PLAYWRIGHT_BASE_URL !== 'https://localhost:3000'
    || !process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.RESEND_API_KEY) {
    throw new Error('Business-period acceptance requires isolated CI without send credentials');
  }
});
test.use({ serviceWorkers: 'block', trace: 'off', screenshot: 'off', video: 'off' });

test('owner saves, reloads and publishes split, night, early and all-day hours independently', async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const email = `hours-${randomUUID()}@example.invalid`; const password = randomUUID();
  const identity = await db.auth.admin.createUser({ email, password, email_confirm: true });
  expect(identity.error).toBeNull();
  const id = randomUUID(); const slug = `hours-${id}`;
  const closed = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(day => [day, null]));
  expect((await db.from('facility_profiles').insert({ id, name: '合成営業時間検証', slug, business_type: 'その他',
    prefecture: '愛知県', city: '西尾市', address: '合成町1', status: 'draft', business_hours: closed })).error).toBeNull();
  expect((await db.from('facility_members').insert({ facility_id: id, user_id: identity.data.user!.id, role: 'owner' })).error).toBeNull();
  await approveSyntheticListing(db,id,identity.data.user!.id,false);
  // 営業時間が無いので、承認しただけでは公開されず、公開待ちの印が付く。
  expect((await db.from('facility_profiles').select('status').eq('id', id).single()).data?.status).toBe('draft');
  expect((await db.from('listing_verification_approvals').select('auto_publish_pending').eq('facility_id', id).single()).data?.auto_publish_pending).toBe(true);
  await page.goto(`/auth/login?redirect=${encodeURIComponent(`/admin/settings?facility_id=${id}`)}`);
  await page.getByRole('button', { name: '必須のみ', exact: true }).click();
  await page.fill('#login-email', email); await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存する', exact: true })).toBeVisible();
  await page.getByLabel('月曜日に営業する', { exact: true }).check();
  const mon = page.getByRole('group', { name: '月曜日', exact: true });
  const cases = [
    { open: '09:00', close: '20:00' }, { open: '18:00', close: '05:00' },
    { open: '05:00', close: '12:00' }, { open: '00:00', close: '24:00' },
  ];
  for (const period of cases) {
    await mon.getByLabel('月曜日の開店時間', { exact: true }).fill(period.open);
    await mon.getByLabel('月曜日の閉店時間', { exact: true }).fill(period.close);
    const saved = page.waitForResponse(r => r.url().includes('/api/admin/settings') && r.request().method() === 'PATCH');
    await page.getByRole('button', { name: '保存する', exact: true }).click();
    expect((await saved).status()).toBe(200);
    expect((await db.from('facility_profiles').select('business_hours').eq('id', id).single()).data?.business_hours).toEqual({ ...closed, mon: period });
    await page.reload();
    // 再読み込み後の取得は認証（5秒）・店舗選択（5秒）・施設情報（8秒）の3段で、各段に期限がある。
    // 「読み込み中」が終わるのを期限の合計（18秒）に余裕を足した時間まで待ち、失敗表示なら値を待たずに落とす。
    await expect(page.getByRole('status', { name: '読み込み中' })).toHaveCount(0, { timeout: 25_000 });
    await expect(page.getByText('施設情報の読み込みに失敗しました')).toHaveCount(0);
    await expect(mon.getByLabel('月曜日の閉店時間', { exact: true })).toHaveValue(period.close);
  }
  await mon.getByLabel('月曜日の開店時間', { exact: true }).fill('09:00');
  await mon.getByLabel('月曜日の閉店時間', { exact: true }).fill('12:30');
  await mon.getByRole('button', { name: '時間帯を追加', exact: true }).click();
  await mon.getByLabel('月曜日の2枠目の開店時間', { exact: true }).fill('15:00');
  await mon.getByLabel('月曜日の2枠目の閉店時間', { exact: true }).fill('18:20');
  const saved = page.waitForResponse(r => r.url().includes('/api/admin/settings') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: '保存する', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(mon.getByLabel('月曜日の2枠目の開店時間', { exact: true })).toHaveValue('15:00');
  const proof = info.outputPath('business-hours-split.png');
  await mon.screenshot({ path: proof });
  await info.attach('business-hours-split', { path: proof, contentType: 'image/png' });
  // 2026-11-03 本人決定：書類の承認のときに公開の条件が揃っていなければ、店舗が設定を終えて揃った時点で自動で公開する。
  // この店舗は営業時間が無い状態で承認しているので、営業時間を保存した時点で公開されている（「公開する」を押す必要は無い）。
  expect((await db.from('facility_profiles').select('status').eq('id', id).single()).data?.status).toBe('published');
  expect((await db.from('listing_verification_approvals').select('auto_publish_pending').eq('facility_id', id).single()).data?.auto_publish_pending).toBe(false);
  await expect(page.getByRole('button', { name: '公開する', exact: true })).toHaveCount(0);
  const visitor = await browser.newContext();
  try {
    const publicPage = await visitor.newPage(); await publicPage.goto(`/facility/${slug}`);
    await publicPage.getByRole('button', { name: '必須のみ', exact: true }).click();
    await publicPage.getByRole('tab', { name: 'アクセス', exact: true }).click();
    await expect(publicPage.getByText('09:00 〜 12:30 ／ 15:00 〜 18:20', { exact: true }).first()).toBeVisible();
    const automaticStatus = publicPage.getByRole('status').filter({ hasText: /営業中|営業時間外|定休日/ });
    await expect(automaticStatus).toBeVisible();
    for (const visible of [false, true]) {
      await page.getByLabel('公開ページに「営業中」などの自動表示を出す', { exact: true }).setChecked(visible);
      const preferenceSaved = page.waitForResponse(r => r.url().includes('/api/admin/settings') && r.request().method() === 'PATCH');
      await page.getByRole('button', { name: '保存する', exact: true }).click();
      expect((await preferenceSaved).status()).toBe(200);
      expect((await db.from('facility_profiles').select('show_business_status').eq('id', id).single()).data?.show_business_status).toBe(visible);
      await page.reload();
      await expect(page.getByLabel('公開ページに「営業中」などの自動表示を出す', { exact: true })).toBeChecked({ checked: visible });
      await publicPage.reload(); await publicPage.getByRole('tab', { name: 'アクセス', exact: true }).click();
      await expect(publicPage.getByText('09:00 〜 12:30 ／ 15:00 〜 18:20', { exact: true }).first()).toBeVisible();
      if (visible) await expect(automaticStatus).toBeVisible();
      else await expect(automaticStatus).toHaveCount(0);
    }
    const structured = await publicPage.locator('script[type="application/ld+json"]').allTextContents();
    expect(structured.join('')).toContain('15:00');
  } finally { await visitor.close(); }
  // Listing-only shops remain without menus/staff/booking activation.
  expect((await db.from('facility_menus').select('id').eq('facility_id', id)).data).toEqual([]);
});
