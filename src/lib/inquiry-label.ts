/**
 * 問い合わせの名前・受付日の表示（毎朝の未完了通知と Slack の「解決済みにする」の返信で共用）。
 * inquiry-backlog と inquiry-slack-actions が互いを読み込むと循環して初期化順で落ちるため、ここに分けた。
 */
import { redactAlertText } from './alert';

export function receivedOn(createdAt: string | null | undefined): string {
  if (!createdAt) return '受付日不明';
  const jst = new Date(new Date(createdAt).getTime() + 9 * 60 * 60 * 1000);
  return `${jst.getUTCMonth() + 1}/${jst.getUTCDate()}受付`;
}

/**
 * お名前は 20 文字（コードポイント単位・サロゲートペアを壊さない）で切る。
 * フォームの名前欄は自由入力なので、全角を半角へ正規化したうえで、数字や「@」を含むもの
 * （電話番号・メールアドレスの書き込み。数字はアラビア数字なども含む Unicode の数字すべて）は載せずに管理画面で確認してもらう。
 * 切ってからではなく、切る前の全文で判定する（切った後だとメールの一部が判定をすり抜けるため）。
 */
const NAME_MAX = 20;
export function nameLabel(name: string | null | undefined): string {
  const normalized = (name ?? '').normalize('NFKC').trim();
  if (!normalized) return 'お名前なし';
  if (/[\p{Nd}@]/u.test(normalized)) return 'お名前は管理画面で確認';
  const chars = Array.from(normalized);
  const label = `${chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join('')}…` : normalized}様`;
  // alert.ts の伏せ字処理（token= 等）にかかる名前は、行ごと伏せ字にされて受付日なども消えるため載せない。
  // 切り詰めて「様」を付けた後の形で判定する（切る前は通っても、切った後にかかることがある・Codex 指摘 PR993-06）
  if (redactAlertText(normalized) !== normalized || redactAlertText(label) !== label) return 'お名前は管理画面で確認';
  return label;
}

/**
 * Slack の「解決済みにする」の返信で、元のメッセージから名前を取れなかったときに使う短い表示（例：「池田 拓郎様・9/22受付」）。
 * 毎朝の通知と同じ規則で名前を整え、同じ伏せ字処理を通す。
 */
export function resolvedInquiryLabel(name: string | null | undefined, createdAt: string | null | undefined): string {
  return redactAlertText(`${nameLabel(name)}・${receivedOn(createdAt)}`);
}
