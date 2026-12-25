import { ACCOUNT_DELETION_BOOKING_GUARD_NOTICE, ACCOUNT_DELETION_NOTICE, FACILITY_RETIREMENT_NOTICE } from './account-deletion-policy';
import { businessTypeLabel } from './business-type-label';
import { businessTypes } from './constants';
import { LISTING_EVIDENCE_MAX_BYTES, listingEvidenceOptions } from './listing-verification-evidence';
import { LISTING_FEES_NOTICE } from './public-listing-terms';
import { LISTING_PUBLISH_REQUIREMENT, REGISTER_PHOTO_REQUIREMENT } from './register-photo-policy';

/**
 * 店舗向け Q&A の単一ソース。公開ページ（/register/faq）・管理画面のヘルプ（/admin/help）・
 * LINE の返信案（line-support-draft.ts）が同じ原稿を使う。
 *
 * - id は公開ページのリンク先（/register/faq#id）になり、LINE で送った後も残る。付けた id は変えない・使い回さない。
 * - 「」で囲む語は、実際の画面のボタン名・欄名だけ（src/lib/__tests__/shop-faq.test.ts が実在を確かめる）。
 * - audience：public＝公開ページだけ、admin＝管理画面だけ、both＝両方。
 */
type Audience = 'public' | 'admin' | 'both';
interface FaqEntry { id: string; q: string; a: string; audience: Audience }

const SECTIONS = [
  {
    category: '申し込む前に',
    items: [
      { id: 'fee', audience: 'public', q: '料金はかかりますか？', a: `${LISTING_FEES_NOTICE}申込だけで有料プランの契約にはなりません。` },
      { id: 'industries', audience: 'public', q: 'どんな業種が掲載できますか？', a: `${businessTypes.filter(type => type !== 'その他').map(businessTypeLabel).join('、')}などが対象です。` },
      { id: 'documents-later', audience: 'public', q: '書類が手元になくても申し込めますか？', a: 'はい。掲載申込は先に送信できます。書類は、申込とアカウント作成の後、公開前にご提出ください。' },
      { id: 'documents', audience: 'public', q: 'どんな書類を提出すればよいですか？', a: `次のうち、どれか1点です。${listingEvidenceOptions.map(option => option.label).join('、')}。PDF・JPEG・PNGで、${LISTING_EVIDENCE_MAX_BYTES / 1024 / 1024}MBまで提出できます。提出は、管理画面の「設定」の「店舗確認書類の提出」から行います。` },
      { id: 'publish-timing', audience: 'public', q: '申し込むとすぐ公開されますか？', a: `いいえ。申込、アカウント作成、書類の提出の後、CareLinkが書類を確認してから公開されます。${LISTING_PUBLISH_REQUIREMENT}` },
      { id: 'photos', audience: 'public', q: '写真がなくても掲載できますか？', a: REGISTER_PHOTO_REQUIREMENT },
      { id: 'multiple-shops', audience: 'public', q: '複数の店舗を掲載できますか？', a: 'はい。店舗ごとに申し込み、1つのアカウントでまとめて管理できます。' },
    ],
  },
  {
    category: 'はじめに',
    items: [
      { id: 'publish', audience: 'both', q: '店舗情報を公開するには？', a: `${LISTING_PUBLISH_REQUIREMENT}「設定」で入力・保存してから、画面上部の「公開する」を押します。無料掲載にメニュー・写真・スタッフは必須ではありません。ネット予約の受付は、さらにメニュー・写真・スタッフ等の準備後に利用できます。` },
      { id: 'staff-hours', audience: 'both', q: 'スタッフの勤務時間を設定するには？', a: '「スタッフ」の一覧で、そのスタッフの「スケジュール」（未登録なら「勤務時間を登録する」）を押し、曜日ごとの勤務時間を入れて「スケジュールを保存」を押します（初めての登録では「この勤務時間で保存する」）。勤務時間を保存するまで、そのスタッフはネット予約を受けられません。' },
      { id: 'menu-add', audience: 'both', q: 'メニューを追加するには？', a: '「メニュー」の「メニュー追加」で、カテゴリ・メニュー名・料金・所要時間を入力して「保存」を押します。写真も選べます（任意）。' },
    ],
  },
  {
    category: '掲載した後の変更',
    items: [
      { id: 'photo-change', audience: 'both', q: '店舗の写真を差し替えるには？', a: '掲載した後も、いつでも変更できます。管理画面の「写真」で種類を選び、「写真を選択（複数可）」から新しい写真を追加します。以前の写真は「掲載から外す」を押すと、店舗のページに表示されなくなります。検索結果に出す写真は「メインに設定」で選べます。' },
      { id: 'shop-info-change', audience: 'both', q: '営業時間や住所を変更するには？', a: '掲載した後も、いつでも変更できます。管理画面の「設定」で「基本情報」「所在地」「営業時間」を直し、「保存する」を押します。' },
      { id: 'menu-change', audience: 'both', q: 'メニューや料金を変更するには？', a: '掲載した後も、いつでも変更できます。管理画面の「メニュー」で、変えたいメニューの「編集」を押して直し、「保存」を押します。一時的に見せたくないメニューは「非公開にする」を押します。' },
    ],
  },
  {
    category: '予約管理',
    items: [
      { id: 'booking-approve', audience: 'both', q: '予約の承認・お断りはどこで？', a: '「予約一覧」で確認待ちの予約を開き、「承認する」または「お断りする」を押します。' },
      { id: 'booking-calendar', audience: 'both', q: '予約表の見方は？', a: 'メニューの「予約表」を開くと、スタッフごとの一日の予約が時間の流れに沿って並びます。空いている時間を押すと、電話などで受けた予約をその場で入れられます。' },
      { id: 'no-show', audience: 'both', q: '無断キャンセルの扱いは？', a: '予約の詳細を開き、「ステータス変更」の「無断キャンセル」を押します（予約の開始時刻を過ぎると選べます）。キャンセル料の割合は「設定」の「キャンセルポリシー」で決められます。' },
    ],
  },
  {
    category: '集客・分析',
    items: [
      { id: 'sales', audience: 'both', q: '売上データはどこで見る？', a: '「分析」で、月別売上・予約数の推移・顧客の内訳・スタッフ別の売上などを確認できます。' },
      { id: 'coupon', audience: 'both', q: 'クーポンの作り方は？', a: '「クーポン」の「新規作成」で、対象（全員・新規・リピーター・期間限定）と割引の種類（定額割引・割合割引・特別価格）を選んで作成します。' },
      { id: 'notification', audience: 'both', q: '予約の通知はどう設定する？', a: '「設定」の「通知設定」で、新規予約・キャンセル・口コミのPush通知と、口コミ・日次売上サマリー・週次レポートのメールをそれぞれオン／オフできます。お客様へのリマインドは「リマインダー設定」で変更できます。' },
    ],
  },
  {
    category: 'アカウント・その他',
    items: [
      { id: 'password', audience: 'public', q: 'パスワードを忘れました', a: 'ログイン画面の「パスワードをお忘れの方」から、再設定の手続きができます。' },
      { id: 'pause', audience: 'both', q: '掲載を一時停止するには？', a: '「設定」の画面上部の「非公開にする」を押します。「公開する」でいつでも再公開できます。' },
      { id: 'withdrawal', audience: 'both', q: '退会・データ削除は？', a: `「設定」ページ下部の「退会・データ削除」から行えます。${ACCOUNT_DELETION_NOTICE}${FACILITY_RETIREMENT_NOTICE}${ACCOUNT_DELETION_BOOKING_GUARD_NOTICE}` },
      { id: 'paid-options', audience: 'admin', q: '料金はかかりますか？', a: '掲載と基本機能は無料です。必要な機能だけを月額で追加できる有料オプションがあり、内容と料金は「設定」の「有料オプション」に表示しています。' },
    ],
  },
] as const satisfies readonly { category: string; items: readonly FaqEntry[] }[];

type Entry = typeof SECTIONS[number]['items'][number];
export type ShopFaqId = Exclude<Entry, { audience: 'admin' }>['id'];
export interface ShopFaqSection { category: string; items: { id: string; q: string; a: string }[] }

function sectionsWithout(hidden: Audience): ShopFaqSection[] {
  return SECTIONS.map(section => ({
    category: section.category,
    items: (section.items as readonly FaqEntry[]).filter(item => item.audience !== hidden).map(({ id, q, a }) => ({ id, q, a })),
  })).filter(section => section.items.length > 0);
}

/** 公開ページに出す Q&A。 */
export const PUBLIC_SHOP_FAQ = sectionsWithout('admin');
/** 管理画面のヘルプに出す Q&A。 */
export const ADMIN_SHOP_FAQ = sectionsWithout('public');
export const SHOP_FAQ_IDS = PUBLIC_SHOP_FAQ.flatMap(section => section.items.map(item => item.id)) as [ShopFaqId, ...ShopFaqId[]];

export const SHOP_FAQ_PATH = '/register/faq';
/** LINE など、サイトの外に書くときの URL。 */
export function shopFaqUrl(id: ShopFaqId): string {
  return `https://carelink-jp.com${SHOP_FAQ_PATH}#${id}`;
}
