import type { PayjpWebhookEvent } from '@/lib/featured-ads-payjp';
import { disputeChargeId } from '@/lib/booking-payjp';
import { notifyOperator, type OperatorNotice } from '@/lib/operator-notify';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** PAY.JP の ID（ch_・sub_・evnt_ 等＋英数字）。これ以外の文字を含む値は載せない（Codex 指摘 ON-09） */
const CHARGE_ID = /^ch_[A-Za-z0-9]{1,64}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,64}$/;
const EVENT_ID = /^evnt_[A-Za-z0-9]{1,64}$/;
const OPTION_KEY = /^[a-z0-9_]{1,64}$/;
/** 運営の管理画面には契約・支払いの一覧が無いので、確かめる場所は PAY.JP にする（Codex 指摘 ON-10） */
const WHERE = 'PAY.JP の管理画面（https://pay.jp/d）';

const SUBSCRIPTION_TITLES: Record<string, string> = {
  'subscription.paused': '月額の支払いができず、有料の機能が止まりました',
  'subscription.deleted': '月額の契約が終了し、有料の機能が止まりました',
  'subscription.canceled': '月額の契約が解約されました（期間の終わりで止まります）',
};

function safe(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

/**
 * PAY.JP のイベントのうち、運営が動く必要のあるものを通知の形にする（それ以外は null）。
 * チャージバックは期限内に反論が要り、支払い失敗・解約は店舗の機能が止まるため（整理表 13・21番）。
 * 載せるのは形を確かめた ID だけ（PAY.JP から届いた値を文字どおりには信じない）。
 */
export function payjpOperatorNotice(event: PayjpWebhookEvent): OperatorNotice | null {
  const eventId = safe(event.id, EVENT_ID) ?? '（不明）';
  if (event.type === 'dispute.created') {
    return {
      title: '決済のチャージバック（異議申立て）が届きました。期限内に対応してください',
      lines: [{ label: '支払いID', value: safe(disputeChargeId(event.data), CHARGE_ID) ?? '（イベントから取り出せませんでした）' }, { label: 'イベントID', value: eventId }],
      whereToCheck: WHERE,
    };
  }
  const title = SUBSCRIPTION_TITLES[event.type];
  if (!title) return null;
  const metadata = (event.data.metadata && typeof event.data.metadata === 'object' ? event.data.metadata : {}) as Record<string, unknown>;
  const facility = safe(metadata.facility_id, UUID);
  const option = safe(metadata.option_key, OPTION_KEY);
  return {
    title,
    lines: [
      { label: '対象', value: option ? `有料オプション（${option}）` : '広告枠' },
      ...(facility ? [{ label: '店舗ID', value: facility }] : []),
      { label: '契約ID', value: safe(event.data.id, SUBSCRIPTION_ID) ?? '（不明）' },
      { label: 'イベントID', value: eventId },
    ],
    whereToCheck: WHERE,
  };
}

/** 対象のイベントなら運営へ知らせる（1回にするのは呼び出し側＝受信記録を初めて作れたときだけ呼ぶ）。throw しない。 */
export async function notifyPayjpEvent(event: PayjpWebhookEvent): Promise<void> {
  try {
    const notice = payjpOperatorNotice(event);
    if (!notice) return;
    const sent = await notifyOperator(notice);
    if (!sent.slack && !sent.email) console.error('[payjp-operator-notice] 運営への通知がどちらも届きませんでした');
  } catch {
    console.error('[payjp-operator-notice] 運営への通知を準備できませんでした');
  }
}
