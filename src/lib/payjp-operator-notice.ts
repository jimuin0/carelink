import type { PayjpWebhookEvent } from '@/lib/featured-ads-payjp';
import type { OperatorNotice } from '@/lib/operator-notify';
import type { OptionKey } from '@/lib/entitlements';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** PAY.JP の ID（ch_・sub_・evnt_ 等＋英数字）。これ以外の文字を含む値は載せない（Codex 指摘 ON-09） */
const CHARGE_ID = /^ch_[A-Za-z0-9]{1,64}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,64}$/;
const EVENT_ID = /^evnt_[A-Za-z0-9]{1,64}$/;
/** 有料オプションの識別子（src/lib/entitlements.ts の OptionKey と同じ。知らない値は載せない） */
const OPTION_KEYS: readonly OptionKey[] = ['reminder_email_3d', 'reminder_line', 'time_adjust_line', 'hpb_integration'];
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

/** チャージバックの対象の支払いID。候補（charge・charge.id・charge_id）のうち形の正しい最初のもの */
function chargeId(data: Record<string, unknown>): string | null {
  const charge = data.charge;
  const candidates = [charge, charge && typeof charge === 'object' ? (charge as Record<string, unknown>).id : undefined, data.charge_id];
  for (const candidate of candidates) {
    const id = safe(candidate, CHARGE_ID);
    if (id) return id;
  }
  return null;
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
      lines: [{ label: '支払いID', value: chargeId(event.data) ?? '（イベントから取り出せませんでした）' }, { label: 'イベントID', value: eventId }],
      whereToCheck: WHERE,
    };
  }
  // 自前のキーだけを引く（'constructor' 等の継承したプロパティを見出しにしない）
  const title = Object.hasOwn(SUBSCRIPTION_TITLES, event.type) ? SUBSCRIPTION_TITLES[event.type] : undefined;
  if (!title) return null;
  const metadata = (event.data.metadata && typeof event.data.metadata === 'object' ? event.data.metadata : {}) as Record<string, unknown>;
  const facility = safe(metadata.facility_id, UUID);
  // option_key が付いていれば有料オプション（知らない値でも広告枠と書かない・Codex 指摘 ON-09）。値は一覧にあるものだけ載せる
  const isOption = typeof metadata.option_key === 'string'; // 振り分け（payjp-webhook.ts）と同じ判定
  const option = OPTION_KEYS.find((key) => key === metadata.option_key) ?? null;
  return {
    title,
    lines: [
      { label: '対象', value: option ? `有料オプション（${option}）` : isOption ? '有料オプション（種類を読めませんでした）' : '広告枠' },
      ...(facility ? [{ label: '店舗ID', value: facility }] : []),
      { label: '契約ID', value: safe(event.data.id, SUBSCRIPTION_ID) ?? '（不明）' },
      { label: 'イベントID', value: eventId },
    ],
    whereToCheck: WHERE,
  };
}
