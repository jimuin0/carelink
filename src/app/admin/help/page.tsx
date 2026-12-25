import Link from 'next/link';
import { SbPageHeader } from '@/components/admin/SbUi';
import { SHOP_LINE_ADD_FRIEND_URL } from '@/lib/line-official';
import { ADMIN_SHOP_FAQ } from '@/lib/shop-faq';

export default function AdminHelpPage() {
  return (
    <div>
      <SbPageHeader title="ヘルプ・FAQ" />

      <div className="bg-sky-50 rounded-xl p-5 mb-6">
        <p className="text-sm text-sky-800">
          お困りのことがありましたら、下記FAQをご確認ください。
          解決しない場合は <Link href="/contact" className="text-sky-600 underline">お問い合わせフォーム</Link> からご連絡ください。
          LINEでも相談を受け付けています（<a href={SHOP_LINE_ADD_FRIEND_URL} target="_blank" rel="noopener noreferrer" className="text-sky-600 underline">LINEで友だち追加</a>）。
        </p>
      </div>

      <div className="space-y-8">
        {ADMIN_SHOP_FAQ.map((section) => (
          <div key={section.category}>
            <h2 className="text-sm font-bold text-gray-800 mb-3 pl-3 border-l-[3px] border-sky-500">{section.category}</h2>
            <div className="space-y-2">
              {section.items.map((item) => (
                <details key={item.id} className="bg-white rounded-xl border border-gray-100">
                  <summary className="p-4 cursor-pointer text-sm font-medium text-gray-800 hover:bg-gray-50 rounded-xl list-none flex items-center justify-between">
                    {item.q}
                    <svg className="w-4 h-4 text-gray-400 shrink-0 transition-transform [[open]>&]:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                  </summary>
                  <div className="px-4 pb-4 text-sm text-gray-600">{item.a}</div>
                </details>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
