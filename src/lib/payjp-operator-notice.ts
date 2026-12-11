import type { SupabaseClient } from '@supabase/supabase-js';
import type { PayjpWebhookEvent } from '@/lib/featured-ads-payjp';
import { disputeChargeId } from '@/lib/booking-payjp';
import { claimOperatorNotice, notifyOperator, type OperatorNotice } from '@/lib/operator-notify';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAYJP_ID = /^[a-z]{2,4}_[A-Za-z0-9]{1,64}$/;
const NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const SUBSCRIPTION_TITLES: Record<string, string> = {
  'subscription.paused': '月額の支払いができず、有料の機能が止まりました',
  'subscription.deleted': '月額の契約が終了し、有料の機能が止まりました',
  'subscription.canceled': '月額の契約が解約されました（期間の終わりで止まります）',
};

function safeId(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

/**
 * PAY.JP のイベントのうち、運営が動く必要のあるものを通知の形にする（それ以外は null）。
 * チャージバックは期限内に反論が要り、支払い失敗・解約は店舗の機能が止まるため（整理表 13・21番）。
 * カード情報・金額以外の個人情報は PAY.JP のイベントに載らないが、念のため ID の形を確かめた値だけを載せる。
 */
export function payjpOperatorNotice(event: PayjpWebhookEvent): OperatorNotice | null {
  if (event.type === 'dispute.created') {
    const charge = disputeChargeId(event.data);
    return {
      title: '決済のチャージバック（異議申立て）が届きました。期限内に PAY.JP で対応してください',
      lines: [{ label: '支払いID', value: charge ?? '（イベントから取り出せませんでした）' }, { label: 'イベントID', value: event.id }],
      adminPath: '/admin/payments',
    };
  }
  const title = SUBSCRIPTION_TITLES[event.type];
  if (!title) return null;
  const metadata = (event.data.metadata && typeof event.data.metadata === 'object' ? event.data.metadata : {}) as Record<string, unknown>;
  const facility = safeId(metadata.facility_id, UUID);
  const option = typeof metadata.option_key === 'string' && /^[a-z0-9_]{1,64}$/.test(metadata.option_key) ? metadata.option_key : null;
  return {
    title,
    lines: [
      { label: '対象', value: option ? `有料オプション（${option}）` : '広告枠' },
      ...(facility ? [{ label: '店舗ID', value: facility }] : []),
      { label: '契約ID', value: safeId(event.data.id, PAYJP_ID) ?? '（不明）' },
      { label: 'イベントID', value: event.id },
    ],
    adminPath: option ? '/admin/payments' : '/admin/featured-ads',
  };
}

/** 対象のイベントなら運営へ1回だけ知らせる。throw しない。 */
export async function notifyPayjpEvent(db: SupabaseClient, event: PayjpWebhookEvent): Promise<void> {
  try {
    const notice = payjpOperatorNotice(event);
    if (!notice) return;
    if (!(await claimOperatorNotice(db, `payjp:${event.id}`, NOTICE_WINDOW_MS))) return;
    const sent = await notifyOperator(notice);
    if (!sent.slack && !sent.email) console.error('[payjp-operator-notice] 運営への通知がどちらも届きませんでした');
  } catch {
    console.error('[payjp-operator-notice] 運営への通知を準備できませんでした');
  }
}
