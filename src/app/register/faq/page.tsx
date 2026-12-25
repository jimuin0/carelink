import type { Metadata } from 'next';
import Link from 'next/link';
import { SHOP_LINE_ADD_FRIEND_URL } from '@/lib/line-official';
import { PUBLIC_SHOP_FAQ, SHOP_FAQ_PATH } from '@/lib/shop-faq';

/**
 * 店舗向けの Q&A（/register/faq）。原稿は src/lib/shop-faq.ts が単一ソース。
 * LINE の返信から #id で直接開くので、答えは折りたたまずに最初から見せる。
 * 色は .theme-ecru の変数だけを使う。
 */

export const metadata: Metadata = {
  // ルート layout の title.template が「| CareLink」を付ける。
  title: 'よくある質問（店舗の方向け）',
  description: '掲載の申込、書類、写真や営業時間の変更、予約の管理など、店舗の方からよくある質問と答え。',
  alternates: { canonical: SHOP_FAQ_PATH },
};

/** <main> はレイアウト（LayoutSwitch）が持つので、ここでは置かない（二重になると landmark 違反）。 */
export default function ShopFaqPage() {
  return <div className="theme-ecru min-h-screen bg-(--ecru-bg) text-(--ecru-text)">
    <div className="section-container mx-auto max-w-3xl py-10 sm:py-14">
      <Link href="/register" className="text-sm underline underline-offset-4">掲載のご案内に戻る</Link>
      <h1 className="mt-6 font-(family-name:--font-serif-jp) text-2xl sm:text-3xl">よくある質問</h1>
      <p className="mt-2 text-sm text-(--ecru-muted)">店舗の方向け</p>

      <nav aria-label="質問の一覧" className="mt-8 rounded-xl border border-(--ecru-line) bg-(--ecru-surface) p-5">
        {PUBLIC_SHOP_FAQ.map(section => (
          <div key={section.category} className="mt-5 first:mt-0">
            <p className="text-sm font-bold">{section.category}</p>
            <ul className="mt-1 text-sm">
              {section.items.map(item => (
                <li key={item.id}><a href={`#${item.id}`} className="inline-block py-1.5 underline underline-offset-4">{item.q}</a></li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      {PUBLIC_SHOP_FAQ.map(section => (
        <section key={section.category} className="mt-12" aria-label={section.category}>
          <h2 className="text-lg font-bold">{section.category}</h2>
          <div className="mt-4 space-y-3">
            {section.items.map(item => (
              <article key={item.id} id={item.id} className="scroll-mt-24 rounded-xl border border-(--ecru-line) bg-(--ecru-surface) p-5 target:border-(--ecru-accent)">
                <h3 className="font-bold">{item.q}</h3>
                <p className="mt-2 text-sm leading-relaxed">{item.a}</p>
              </article>
            ))}
          </div>
        </section>
      ))}

      <p className="mt-12 text-sm">ここに無いことは、お気軽にご相談ください。</p>
      <p className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
        <a href={SHOP_LINE_ADD_FRIEND_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">LINEで相談する（店舗の方向け）</a>
        <Link href="/contact" className="underline underline-offset-4">お問い合わせフォーム</Link>
      </p>
    </div>
  </div>;
}
