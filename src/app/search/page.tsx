import { Suspense } from 'react';
import { DiagnosedError } from '@/lib/alert';
import { firstSearchParams } from '@/lib/search-params';
import Link from '@/components/BrowseLink';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { searchFacilities, getMonthlyBookingCounts, getAvailableFacilityIds, getFeaturedFacilities, getAvailableAreasAndTypes } from '@/lib/facilities';
import SearchBar from '@/components/search/SearchBar';
import Pagination from '@/components/search/Pagination';
import SearchFilters from '@/components/search/SearchFilters';
import MobileFilterButton from '@/components/search/MobileFilterButton';
import ViewToggle from '@/components/search/ViewToggle';
import { businessTypeLabel } from '@/lib/business-type-label';

export const dynamic = 'force-dynamic';

import { SITE_URL } from '@/lib/constants';
import { safeJsonLd } from '@/lib/json-ld';
import Button from '@/components/ui/Button';

interface Props {
  searchParams: Promise<{
    keyword?: string; type?: string; area?: string; city?: string; sort?: string; page?: string;
    rating_min?: string; price_min?: string; price_max?: string; features?: string;
    symptom?: string; insurance?: string;
    lat?: string; lng?: string; available_date?: string; available_time?: string;
  }>;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const rawSearchParams = await props.searchParams;
  const searchParams = firstSearchParams(rawSearchParams);
  const parts: string[] = [];
  if (searchParams.area) parts.push(searchParams.area + (searchParams.city || ''));
  if (searchParams.type) parts.push(businessTypeLabel(searchParams.type));
  if (searchParams.keyword) parts.push(`「${searchParams.keyword}」`);

  const titlePrefix = parts.length > 0 ? `${parts.join('の')}` : 'サロン・クリニック';
  const currentPage = Math.max(1, parseInt(searchParams.page || '1') || 1);
  const title = currentPage > 1 ? `${titlePrefix}検索（${currentPage}ページ目）` : `${titlePrefix}検索`;
  const description = parts.length > 0
    ? `${titlePrefix}の一覧。メニュー・料金・口コミを比較して予約できます。`
    : '美容サロン・鍼灸院・整骨院・介護施設・病院を検索。エリア・業種で簡単に探せます。メニュー・料金・口コミもチェック。';

  const hasAnySearchState = Object.values(rawSearchParams).some((value) =>
    Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.length > 0,
  );

  return {
    title,
    description,
    alternates: { canonical: '/search' },
    openGraph: { title, description },
    robots: hasAnySearchState ? { index: false, follow: true } : { index: true, follow: true },
  };
}

export default async function SearchPage(props: Props) {
  const searchParams = firstSearchParams(await props.searchParams);
  const validSorts = ['rating', 'newest', 'popular'] as const;
  const sort = validSorts.includes(searchParams.sort as typeof validSorts[number])
    ? (searchParams.sort as typeof validSorts[number])
    : 'newest';

  const params = {
    keyword: searchParams.keyword,
    type: searchParams.type,
    prefecture: searchParams.area,
    sort,
    page: searchParams.page ? (parseInt(searchParams.page) || 1) : 1,
    // 市区町村は同名（北区など）が複数の都道府県にあるため、都道府県と組でだけ効かせる。
    city: searchParams.area ? searchParams.city : undefined,
    rating_min: searchParams.rating_min ? parseFloat(searchParams.rating_min) : undefined,
    price_min: searchParams.price_min ? parseInt(searchParams.price_min) : undefined,
    price_max: searchParams.price_max ? parseInt(searchParams.price_max) : undefined,
    features: searchParams.features?.split(',').filter(Boolean),
    // 症状・保険適用（以前は読まれず無視されていた）。検索側は対応済みだが、施設が値を保存できる
    // 管理画面が無いため絞り込みパネルには出していない（src/__tests__/search-filter-write-paths.test.ts）。
    symptom: searchParams.symptom,
    insurance: searchParams.insurance === '1',
    lat: searchParams.lat ? parseFloat(searchParams.lat) : undefined,
    lng: searchParams.lng ? parseFloat(searchParams.lng) : undefined,
    available_date: searchParams.available_date,
    available_time: searchParams.available_time,
  };

  const { facilities, total, perPage, error } = await searchFacilities(params);
  // A failed read (including partial data) is not an empty search. Use the
  // existing search error boundary, without exposing database response details.
  if (error) {
    // 2026-12-05: 原因の DB エラーコードがどこにも残らず、本番 500 を追えなかった。
    // PostgREST/PostgreSQL のコード（例 57014・PGRST301）だけを安全な識別子として残す。
    const diagnosed = new DiagnosedError('SEARCH_RESULTS_UNAVAILABLE', (error as { code?: unknown } | null)?.code);
    console.error('[search] searchFacilities failed', { code: diagnosed.sqlCode });
    throw diagnosed;
  }
  const totalPages = Math.ceil(total / perPage);

  // Build base URL for pagination
  const baseParams = new URLSearchParams();
  if (searchParams.keyword) baseParams.set('keyword', searchParams.keyword);
  if (searchParams.type) baseParams.set('type', searchParams.type);
  if (searchParams.area) baseParams.set('area', searchParams.area);
  if (searchParams.area && searchParams.city) baseParams.set('city', searchParams.city);
  if (searchParams.sort) baseParams.set('sort', searchParams.sort);
  if (searchParams.rating_min) baseParams.set('rating_min', searchParams.rating_min);
  if (searchParams.price_min) baseParams.set('price_min', searchParams.price_min);
  if (searchParams.price_max) baseParams.set('price_max', searchParams.price_max);
  if (searchParams.features) baseParams.set('features', searchParams.features);
  if (searchParams.symptom) baseParams.set('symptom', searchParams.symptom);
  if (searchParams.insurance === '1') baseParams.set('insurance', '1');
  if (searchParams.available_date) baseParams.set('available_date', searchParams.available_date);
  if (searchParams.available_time) baseParams.set('available_time', searchParams.available_time);
  // 現在地検索の 2 ページ目以降も同じ位置で探す（以前は落としていて、2 ページ目が全国の結果になった）。
  if (searchParams.lat && searchParams.lng) {
    baseParams.set('lat', searchParams.lat);
    baseParams.set('lng', searchParams.lng);
  }
  const baseUrl = `/search?${baseParams.toString()}`;

  // 結果より後ろのページ（古いリンク・絞り込みで件数が減った後など）は 1 ページ目へ戻す。
  // 空のページやエラー画面を見せない。baseUrl は page を持たないので戻った先で再び飛ばない。
  if (params.page > 1 && params.page > totalPages) redirect(baseUrl);

  // 広告枠: 1ページ目のみ上位表示施設を取得
  const featuredFacilities = (params.page || 1) === 1
    ? await getFeaturedFacilities(searchParams.type, searchParams.area)
    : [];

  // 0件のときだけ、再検索候補として「実際に掲載のあるエリア・業種」を引く。
  // 結果があるときは不要なクエリを発生させない（0件時のみの追加コスト）。
  const { areas: availableAreas, types: availableTypes } =
    facilities.length === 0 ? await getAvailableAreasAndTypes() : { areas: [], types: [] };

  // 緊急性シグナル: 当月予約件数 + 空き検索
  const facilityIds = facilities.map((f) => f.id);
  const [bookingCounts, availableIds] = await Promise.all([
    facilityIds.length > 0 ? getMonthlyBookingCounts(facilityIds) : Promise.resolve({}),
    searchParams.available_date && facilityIds.length > 0
      ? getAvailableFacilityIds(facilityIds, searchParams.available_date, searchParams.available_time)
      : Promise.resolve(null),
  ]);


  // Breadcrumb
  const breadcrumbs: { label: string; href?: string }[] = [{ label: 'トップ', href: '/' }];
  if (searchParams.type) breadcrumbs.push({ label: businessTypeLabel(searchParams.type), href: `/search?type=${encodeURIComponent(searchParams.type)}` });
  if (searchParams.area) breadcrumbs.push({ label: searchParams.area + (searchParams.city || '') });
  if (searchParams.keyword) breadcrumbs.push({ label: `「${searchParams.keyword}」` });
  if (breadcrumbs.length === 1) breadcrumbs.push({ label: 'サロン・クリニック検索' });

  const breadcrumbJsonLd = {
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: breadcrumbs.map((item, i) => ({
      "@type": "ListItem", position: i + 1, name: item.label,
      ...(item.href && { item: `${SITE_URL}${item.href}` }),
    })),
  };

  // Active filter count
  const filterCount = [
    searchParams.rating_min, searchParams.price_min, searchParams.price_max, searchParams.features,
    searchParams.symptom, searchParams.insurance === '1',
  ].filter(Boolean).length;

  return (
    <div className="bg-gray-50 min-h-screen">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumbJsonLd) }} />
      {/* Hero */}
      <section className="bg-linear-to-br from-sky-50 to-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
          <nav className="mb-4" aria-label="パンくずリスト">
            <ol className="crumbs flex items-center gap-1.5 text-xs text-gray-500 flex-wrap">
              {breadcrumbs.map((item, i) => (
                <li key={i} className="flex items-center gap-1.5">
                  {i > 0 && <span>/</span>}
                  {item.href && i < breadcrumbs.length - 1 ? (
                    <Link href={item.href} className="hover:text-sky-600 transition-colors">{item.label}</Link>
                  ) : (
                    <span className="text-gray-600 font-medium">{item.label}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          <h1 className="jp-balance text-2xl sm:text-3xl font-bold text-center mb-6">サロン・クリニックを探す</h1>
          <Suspense fallback={null}><SearchBar /></Suspense>
        </div>
      </section>
      {/* Main Content */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex gap-8">
          {/* デスクトップ: サイドバー */}
          <aside className="hidden lg:block w-64 shrink-0">
            <div className="sticky top-4">
              <Suspense fallback={null}>
                <SearchFilters className="bg-white rounded-2xl shadow-xs p-5" />
              </Suspense>
            </div>
          </aside>

          {/* メインコンテンツ */}
          <div className="flex-1 min-w-0">
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
              <h2 className="jp-balance text-gray-600 text-sm font-normal">
                <span className="font-bold text-gray-900 text-lg">{total}</span> 件見つかりました
                {filterCount > 0 && <span className="ml-2 text-xs text-sky-700">(フィルター{filterCount}件適用中)</span>}
              </h2>
              <div className="flex items-center gap-2">
                <SortLink current={sort} value="newest" label="新着順" searchParams={searchParams} />
                <SortLink current={sort} value="rating" label="評価順" searchParams={searchParams} />
                <SortLink current={sort} value="popular" label="人気順" searchParams={searchParams} />
              </div>
            </div>

            {/* 広告枠: スポンサー施設 */}
            {featuredFacilities.length > 0 && (
              <div className="mb-4">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xs text-gray-600 bg-gray-100 px-2 py-0.5 rounded-full">スポンサー</span>
                </div>
                <ViewToggle
                  facilities={featuredFacilities}
                  bookingCounts={{}}
                  availableIds={undefined}
                  sponsored
                />
                <div className="mt-3 border-t border-dashed border-gray-200" />
              </div>
            )}

            {/* Cards/Map with view toggle */}
            {facilities.length > 0 ? (
              <>
                <ViewToggle facilities={facilities} bookingCounts={bookingCounts} availableIds={availableIds ? Array.from(availableIds) : undefined} />
                <Pagination currentPage={params.page} totalPages={totalPages} baseUrl={baseUrl} />
              </>
            ) : (
              <div className="space-y-6">
                {/* 0件メッセージ */}
                <div className="text-center py-12 bg-white rounded-xl">
                  <svg className="w-14 h-14 text-gray-200 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <p className="jp-balance text-gray-700 font-bold mb-1">該当する施設が見つかりませんでした</p>
                  <p className="jp-pretty text-gray-500 text-sm mb-6">検索条件を変えて、もう一度お試しください</p>
                  <div className="flex flex-col sm:flex-row gap-3 justify-center flex-wrap">
                    <Button href="/search">すべての施設を見る</Button>
                    {searchParams.type && (
                      <Button
                        href={`/search?${searchParams.area ? `area=${encodeURIComponent(searchParams.area)}` : ''}`}
                        variant="ghost"
                      >
                        業種を外して検索
                      </Button>
                    )}
                    {searchParams.area && (
                      <Button
                        href={`/search?${searchParams.type ? `type=${encodeURIComponent(searchParams.type)}` : ''}`}
                        variant="ghost"
                      >
                        エリアを外して検索
                      </Button>
                    )}
                  </div>
                </div>

                {/* 掲載のあるエリア・業種（DB の実在値のみ。ハードコードすると 0件→0件 の連鎖を招く） */}
                {(availableAreas.length > 0 || availableTypes.length > 0) && (
                  <div className="bg-white rounded-xl p-6">
                    <h3 className="jp-balance text-sm font-bold text-gray-700 mb-1">掲載のあるエリア・業種から探す</h3>
                    <p className="text-xs text-gray-500 mb-4">現在ご紹介できる施設があるのは以下です。</p>
                    <div className="flex flex-wrap gap-2">
                      {availableAreas.map((area) => (
                        <Link
                          key={area}
                          href={`/search?area=${encodeURIComponent(area)}`}
                          className="px-3 py-1.5 bg-sky-50 text-sky-700 text-xs font-medium rounded-full hover:bg-sky-100 transition-colors"
                        >
                          {area}
                        </Link>
                      ))}
                      {availableTypes.map((type) => (
                        <Link
                          key={type}
                          href={`/search?type=${encodeURIComponent(type)}`}
                          className="px-3 py-1.5 bg-gray-100 text-gray-600 text-xs font-medium rounded-full hover:bg-gray-200 transition-colors"
                        >
                          {businessTypeLabel(type)}
                        </Link>
                      ))}
                    </div>
                  </div>
                )}

                {/* 施設掲載CTA */}
                <div className="bg-linear-to-r from-sky-50 to-indigo-50 rounded-xl p-6 flex items-center justify-between gap-4 flex-wrap">
                  <div>
                    <p className="jp-balance font-bold text-gray-800">お探しの施設が見つかりませんでしたか？</p>
                    <p className="jp-pretty text-sm text-gray-500 mt-0.5">CareLink は施設の無料掲載を受け付けています。オーナー様はぜひご登録を。</p>
                  </div>
                  {/* 登録 CTA は高意図の導線なので従来どおり先読みさせる（components/BrowseLink.tsx）。 */}
                  <Button href="/register" prefetch="auto" className="shrink-0">
                    無料で施設を掲載する
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {/* モバイル: フィルターボタン */}
      <MobileFilterButton filterCount={filterCount} />
    </div>
  );
}

function SortLink({ current, value, label, searchParams }: {
  current: string; value: string; label: string; searchParams: Awaited<Props['searchParams']>;
}) {
  const params = new URLSearchParams();
  if (searchParams.keyword) params.set('keyword', searchParams.keyword);
  if (searchParams.type) params.set('type', searchParams.type);
  if (searchParams.area) params.set('area', searchParams.area);
  if (searchParams.rating_min) params.set('rating_min', searchParams.rating_min);
  if (searchParams.price_min) params.set('price_min', searchParams.price_min);
  if (searchParams.price_max) params.set('price_max', searchParams.price_max);
  if (searchParams.features) params.set('features', searchParams.features);
  if (searchParams.symptom) params.set('symptom', searchParams.symptom);
  if (searchParams.insurance === '1') params.set('insurance', '1');
  if (searchParams.available_date) params.set('available_date', searchParams.available_date);
  if (searchParams.available_time) params.set('available_time', searchParams.available_time);
  params.set('sort', value);

  return (
    <Link
      href={`/search?${params.toString()}`}
      scroll={false}
      className={`text-sm px-3 py-1.5 rounded-full ${
        current === value ? 'bg-sky-100 text-sky-700 font-bold' : 'text-gray-500 hover:bg-gray-100'
      }`}
    >
      {label}
    </Link>
  );
}

// MobileFilterButton moved to src/components/search/MobileFilterButton.tsx (Client Component)
