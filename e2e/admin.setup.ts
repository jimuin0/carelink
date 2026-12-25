import { managedVM } from '../scripts/managed-vm.cjs';
// 管理画面（オーナー）E2E のセットアップ。
// 1) CI の隔離 Supabase（supabase start で起動した一時 DB）に service role で
//    テスト店舗＋オーナー＋スタッフ＋予約を seed する（本番には触れない）。
// 2) 実 UI（/auth/login）でそのオーナーとしてログインし、認証済み storageState を保存する。
// admin.spec.ts はこの storageState を使って /admin/* を認証状態で検証する。
import { test as setup, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import fs from 'fs';
import path from 'path';
import { ADMIN_AUTH_FILE, PENDING_BOOKING_FILE, CONFIRMED_BOOKING_FILE, MANUAL_BOOKING_FILE, SEED, jstToday } from './admin.fixtures';
import { approveSyntheticListing } from './listing-verification-fixture';

// supabase-js v2 は Node 20 で createClient 時に WebSocket（realtime 用）を要求し throw する。
// seed は REST（auth.admin / from().insert）のみで realtime に接続しないため、ダミーを与えて
// 構築時の throw を回避する（接続しないのでダミーの実体は一切使われない）。
if (!globalThis.WebSocket) {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = class {};
}

setup('provision test owner and authenticate', async ({ page }) => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('admin.setup: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定（CI の supabase start 由来の env が必要）');
  }
  // Never seed into a remote project, even if credentials are accidentally
  // inherited. Both the API and the application must be localhost resources.
  const dbUrl = new URL(url);
  const appUrl = new URL(process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000');
  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  const localDependencyPort = dbUrl.port === '54321' || (dbUrl.port === '54330'
    && (process.env.GITHUB_ACTIONS === 'true' || managedVM()) && process.env.CI === 'true'
    && url === 'https://localhost:54330' && process.env.PLAYWRIGHT_BASE_URL === 'https://localhost:3000');
  if (!localHosts.includes(dbUrl.hostname) || !localDependencyPort
    || !localHosts.includes(appUrl.hostname) || appUrl.port !== '3000') {
    throw new Error('admin.setup: isolated localhost Supabase/application required; no seed was sent');
  }

  const sb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const ts = `${Date.now()}`;
  const email = `e2e-owner-${ts}@example.invalid`;
  const password = 'TestOwner2026!';
  const today = jstToday();

  // 1) 店舗（公開・ただし勤務スケジュール未設定＝予約不能警告の検証対象）
  const { data: fac, error: fe } = await sb
    .from('facility_profiles')
    .insert({
      name: `E2Eテスト店舗_${ts}`,
      slug: `e2e-admin-${ts}`,
      business_type: 'ヘアサロン',
      prefecture: '東京都',
      city: 'テスト市',
      address: 'テスト1-1-1',
      status: 'draft',
    })
    .select('id')
    .single();
  if (fe) throw new Error('seed facility: ' + fe.message);
  const facilityId = fac.id as string;

  // 2) オーナーユーザー
  const { data: cu, error: ce } = await sb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: 'E2Eテスト管理者' },
  });
  if (ce) throw new Error('seed user: ' + ce.message);
  const userId = cu.user.id;

  // 3) オーナー権限（middleware の /admin 認可に必須）
  const { error: me } = await sb
    .from('facility_members')
    .insert({ user_id: userId, facility_id: facilityId, role: 'owner' });
  if (me) throw new Error('seed member: ' + me.message);
  await approveSyntheticListing(sb,facilityId,userId);

  // 4) スタッフ（staffCount>0 にして「スケジュール未設定」警告経路を検証）
  const { data: staff, error: se } = await sb
    .from('staff_profiles')
    .insert([
      { facility_id: facilityId, name: SEED.staffName, slug: `e2e-staff-${ts}`, sort_order: 1, is_active: true },
    ])
    .select('id');
  if (se) throw new Error('seed staff: ' + se.message);
  const staffId = staff[0].id as string;

  // Unpublished menus are available to authorized telephone/manual booking.
  // They must not make an otherwise unprepared listing online-bookable.
  const { data: menus, error: menuError } = await sb.from('facility_menus').insert([
    { facility_id: facilityId, category: '合成検証', name: SEED.manualMenuFirst, price: 3000, duration_minutes: 30, sort_order: 1, is_published: false },
    { facility_id: facilityId, category: '合成検証', name: SEED.manualMenuSecond, price: 2000, duration_minutes: 30, sort_order: 2, is_published: false },
  ]).select('id,name');
  if (menuError || menus?.length !== 2) throw new Error('seed manual menus failed');

  // 5) 予約（本日）: 完了/無断/確定 → 本日売上・無断キャンセル率・最近の予約を検証
  // emailは電話・窓口予約でNULLを許可。ここはメール付き既存予約のfixture。
  const customerEmail = 'e2e-customer@example.invalid';
  const { data: seededBookings, error: be } = await sb.from('bookings').insert([
    { facility_id: facilityId, staff_id: staffId, booking_date: today, start_time: '10:00', end_time: '11:00', customer_name: SEED.completedCustomer, email: customerEmail, status: 'completed', total_price: SEED.completedPriceYen },
    { facility_id: facilityId, staff_id: staffId, booking_date: today, start_time: '12:00', end_time: '13:00', customer_name: SEED.noShowCustomer, email: customerEmail, status: 'no_show', total_price: SEED.noShowPriceYen },
    // 確定予約は退店レジ会計で「完了」にする。会計の確定は予約の開始時刻（JST）を過ぎてから（20261023020100）なので、
    // 実行時刻に関わらず開始済みになる本日 00:00 開始にする。
    { facility_id: facilityId, staff_id: staffId, booking_date: today, start_time: '00:00', end_time: '01:00', customer_name: SEED.confirmedCustomer, email: customerEmail, status: 'confirmed', total_price: SEED.confirmedPriceYen },
  ]).select('id, status');
  if (be) throw new Error('seed bookings: ' + be.message);
  const confirmedId = (seededBookings ?? []).find((b) => b.status === 'confirmed')?.id;
  if (!confirmedId) throw new Error('seed bookings: confirmed の id が取得できません');

  // 5b) 承認待ち(pending)予約を1件 seed し id を控える（予約処理＝承認の書き込みフロー検証用）
  const { data: pending, error: pe } = await sb.from('bookings').insert({
    facility_id: facilityId, staff_id: staffId, booking_date: today, start_time: '16:00', end_time: '17:00',
    customer_name: SEED.pendingCustomer, email: customerEmail, status: 'pending', total_price: 7000,
  }).select('id').single();
  if (pe) throw new Error('seed pending booking: ' + pe.message);

  // 6) 実 UI でログイン（@supabase/ssr の認証 Cookie を確立）。
  // ブラウザの Supabase 通信は CSP connect-src で許可されている必要がある（env 由来で導出）。
  await page.goto('/auth/login?redirect=/admin');
  await page.fill('#login-email', email);
  await page.fill('#login-password', password);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  // サインイン成功＝/auth/login を離れる。失敗時は理由を明示して投げる。
  const outcome = await Promise.race([
    page.waitForURL((u) => !u.pathname.startsWith('/auth/login'), { timeout: 20000 }).then(() => 'navigated').catch(() => 'timeout'),
    page.getByText('メールアドレスまたはパスワードが正しくありません').waitFor({ timeout: 20000 }).then(() => 'bad-credentials').catch(() => 'no-error'),
  ]);
  if (outcome !== 'navigated') {
    throw new Error(`admin E2E ログイン失敗 (outcome=${outcome}, url=${page.url()})`);
  }
  // Cookie 確立後にフル遷移し、RSC リクエストに Cookie を確実に載せてダッシュボードを描画。
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'ダッシュボード' })).toBeVisible({ timeout: 15000 });

  // 7) 認証済み storageState＋承認待ち予約 id を保存
  fs.mkdirSync(path.dirname(ADMIN_AUTH_FILE), { recursive: true });
  await page.context().storageState({ path: ADMIN_AUTH_FILE });
  fs.writeFileSync(PENDING_BOOKING_FILE, JSON.stringify({ id: pending.id }));
  fs.writeFileSync(CONFIRMED_BOOKING_FILE, JSON.stringify({ id: confirmedId }));
  fs.writeFileSync(MANUAL_BOOKING_FILE, JSON.stringify({ facilityId, staffId,
    menuIds: [SEED.manualMenuSecond, SEED.manualMenuFirst].map(name => menus.find(menu => menu.name === name)!.id) }));
});
