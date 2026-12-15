import { managedVM } from '../scripts/managed-vm.cjs';
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { confirmSyntheticBookingPreparation } from './booking-preparation.seed';
import { approveSyntheticListing } from './listing-verification-fixture';

// Listing-only stores are valid. A known ready synthetic fixture avoids both
// an arbitrary first result and assertions that silently skip when none exists.
test.describe('予約フロー（UI確認）', () => {
  let slug: string;
  test.beforeAll(async () => {
    if (process.env.CI !== 'true' || (process.env.GITHUB_ACTIONS !== 'true' && !managedVM())
      || process.env.NEXT_PUBLIC_SUPABASE_URL !== 'https://localhost:54330'
      || process.env.PLAYWRIGHT_BASE_URL !== 'https://localhost:3000') {
      throw new Error('booking UI fixture requires the managed disposable CI lifecycle');
    }
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } });
    slug = `synthetic-booking-ui-${randomUUID()}`;
    const facility = await db.from('facility_profiles').insert({ name: '合成予約UI確認店', slug,
      business_type: 'ヘアサロン', prefecture: '東京都', city: '検証市', address: '合成町1', status: 'draft' })
      .select('id').single();
    if (facility.error || !facility.data) throw new Error('synthetic booking facility setup failed');
    const id = facility.data.id;
    await approveSyntheticListing(db, id);
    const menu = await db.from('facility_menus').insert({ facility_id: id, name: '合成カット',
      category: 'カット', price: 5000, duration_minutes: 60, is_published: true });
    const staff = await db.from('staff_profiles').insert({ facility_id: id, name: '合成スタッフ',
      slug: `${slug}-staff`, is_active: true }).select('id').single();
    if (menu.error || staff.error || !staff.data) throw new Error('synthetic booking catalog setup failed');
    // 勤務時間の無いスタッフは予約を受けられない（facility_booking_ready）。勤務は明示して作る。
    const week = await db.from('staff_schedules').insert(Array.from({ length: 7 }, (_, day) => ({
      staff_id: staff.data.id, day_of_week: day, start_time: '09:00', end_time: '20:00' })));
    if (week.error) throw new Error('synthetic booking schedule setup failed');
    await confirmSyntheticBookingPreparation(db, id);
  });

  test('施設詳細ページが表示される', async ({ page }) => {
    await page.goto(`/facility/${slug}`);
    await expect(page.getByRole('heading', { name: '合成予約UI確認店', level: 1, exact: true })).toBeVisible();
  });

  test('予約ページへのリンクが存在する', async ({ page }) => {
    await page.goto(`/facility/${slug}`);
    const bookingLink = page.locator(`a[href="/facility/${slug}/booking"]`).first();
    await expect(bookingLink).toBeVisible();
    await bookingLink.click();
    await expect(page.getByRole('button', { name: /合成カット/ })).toBeVisible();
  });
});

test.describe('予約フォーム', () => {
  test('未ログインでは認証ページにリダイレクト', async ({ page }) => {
    await page.goto('/mypage/bookings');
    await expect(page).toHaveURL(/\/auth\/login\?redirect=/);
  });
});
