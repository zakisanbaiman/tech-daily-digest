import { createHash } from "node:crypto";
import { fallbackQuip, pickCharacter, wrapQuip } from "./comic.js";
import { groupByGenre, type GenreGroup } from "./genre.js";
import {
  hasSummarizableSource,
  needsTitleTranslation,
  toTitleTranslationLine,
} from "./summarySource.js";
import type { AiSummary, Article, DigestData, FeedResult } from "./types.js";
import { isSafeImageUrl, isSafeNavigationUrl } from "./urlSafety.js";

/** 壊れたサムネイルを消す。CSP のハッシュと一致させるため、空白を変えない。 */
const THUMB_ERROR_SCRIPT =
  'document.addEventListener("error",function(e){var t=e.target;if(t&&t.classList&&t.classList.contains("pick-thumb"))t.remove();},true);';

function contentSecurityPolicy(allowThumbScript: boolean): string {
  const scriptSrc = allowThumbScript
    ? `'sha256-${createHash("sha256").update(THUMB_ERROR_SCRIPT).digest("base64")}'`
    : "'none'";
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "img-src https:",
    "style-src 'unsafe-inline'",
    `script-src ${scriptSrc}`,
  ].join("; ");
}

function securityMeta(allowThumbScript: boolean): string {
  return `<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(allowThumbScript)}">`;
}

function renderAnchor(className: string, href: string, text: string): string {
  if (!isSafeNavigationUrl(href)) {
    return `<span class="${className}">${escapeHtml(text)}</span>`;
  }
  return `<a class="${className}" href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

export interface RenderOptions {
  /** アーカイブ一覧ページへの相対パス（index.html からは "archive/"、アーカイブ内コピーからは "./"） */
  archiveIndexHref: string;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"] as const;

export function formatDateJa(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const weekday = WEEKDAYS_JA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}年${m}月${d}日（${weekday}）`;
}

/**
 * マストヘッド直下の1コマ漫画。キャラは日替わり、セリフは AI 概況（comicQuip）、
 * AI なしの日はキャラ固有のフォールバックセリフで必ず描画される。
 */
function renderComicStrip(data: DigestData): string {
  const character = pickCharacter(data.date);
  const quip = data.aiSummary?.comicQuip || fallbackQuip(character, data.date);
  const lines = wrapQuip(quip);
  const visibleQuip = lines.join("");
  const lineHeight = 24;
  const bubbleH = lines.length * lineHeight + 28;
  const bubbleY = Math.round((170 - bubbleH) / 2);
  const firstLineY = bubbleY + bubbleH / 2 - ((lines.length - 1) * lineHeight) / 2 + 6;
  const text = lines
    .map(
      (line, i) =>
        `<tspan x="418" y="${firstLineY + i * lineHeight}">${escapeHtml(line)}</tspan>`,
    )
    .join("");
  const tag = `今日の${character.name}`;
  const tagWidth = [...tag].length * 13 + 14;
  return `
  <section class="comic">
    <svg viewBox="0 0 680 170" role="img" aria-label="${escapeHtml(`今日の一コマ: ${character.name}「${visibleQuip}」`)}">
      <rect x="2" y="2" width="676" height="166" rx="6" fill="#FFFDF7" stroke="#4A4A4A" stroke-width="3"/>
      <rect x="14" y="12" width="${tagWidth}" height="22" fill="#4A4A4A"/>
      <text x="${14 + tagWidth / 2}" y="28" font-size="12" fill="#FFFFFF" text-anchor="middle">${escapeHtml(tag)}</text>
      <g transform="translate(30 38) scale(1.18)">${character.svg}</g>
      <rect x="188" y="${bubbleY}" width="460" height="${bubbleH}" rx="16" fill="#FFFFFF" stroke="#4A4A4A" stroke-width="2.5"/>
      <path d="M190 75 L156 89 L190 97" fill="#FFFFFF" stroke="#4A4A4A" stroke-width="2.5" stroke-linejoin="round"/>
      <text font-size="16.5" fill="#4A4A4A" text-anchor="middle">${text}</text>
    </svg>
  </section>`;
}

function renderTopPicks(summary: AiSummary, articles: Article[]): string {
  if (summary.topPicks.length === 0) return "";
  const byUrl = new Map(articles.map((a) => [a.url, a]));
  const items = summary.topPicks
    .map((pick, i) => {
      const article = byUrl.get(pick.url);
      if (!article) return "";
      const thumb =
        pick.imageUrl && isSafeImageUrl(pick.imageUrl)
          ? `<img class="pick-thumb" src="${escapeHtml(pick.imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
          : "";
      return `
      <li class="pick">
        <span class="pick-no">${String(i + 1).padStart(2, "0")}</span>
        <div class="pick-body">
          ${renderAnchor("pick-title", article.url, article.title)}
          <p class="pick-reason">${escapeHtml(pick.reason)}</p>
          <span class="pick-source">${escapeHtml(article.sourceNames.join(" × "))}</span>
        </div>
        ${thumb}
      </li>`;
    })
    .join("");
  return `
  <section class="top-picks">
    <h2 class="section-title">今日の注目</h2>
    <ol class="picks">${items}</ol>
  </section>`;
}

interface ArticleRenderOptions {
  /** おすすめ度（ジャンル別レイアウトのみ） */
  stars?: number;
  /** 媒体バッジを常に表示するか（ジャンル別レイアウトでは媒体がセクションから消えるため必須） */
  showSource?: boolean;
  /**
   * ジャンル欄の抜粋を CSS で数行に畳む。
   * 文字列は切り詰めず DOM に残す。今日の注目と日次概況では使わない。
   */
  clampExcerpt?: boolean;
}

/**
 * 材料不足の英語記事に抜粋欄へ出していた文言。
 * 要約プロンプトや本文取得では作らず、レンダラーだけがこの段落を足していた。
 * 空の抜粋も、この文言だけの抜粋も、情報のない行になるので段落自体を出さない。
 */
const OMITTED_EXCERPT = "本文情報なし";

function excerptHtml(article: Article, options: ArticleRenderOptions): string {
  const text = article.excerpt.trim();
  if (text.length === 0 || text === OMITTED_EXCERPT) return "";
  return `<p class="${excerptClass(options)}">${escapeHtml(article.excerpt)}</p>`;
}

/** ★★★ は3行、★★ と ★ は2行。本文そのものは変えない。 */
function excerptClass(options: ArticleRenderOptions): string {
  if (!options.clampExcerpt) return "article-excerpt";
  return options.stars === 3
    ? "article-excerpt excerpt-clamp excerpt-clamp-3"
    : "article-excerpt excerpt-clamp";
}

function renderArticle(
  article: Article,
  summaryJa: string | undefined,
  options: ArticleRenderOptions = {},
  titleJa?: string,
): string {
  const badges: string[] = [];
  if (options.showSource || article.sources.length > 1) {
    const multi = article.sources.length > 1;
    badges.push(
      `<span class="badge ${multi ? "badge-multi" : "badge-source"}">${escapeHtml(article.sourceNames.join(" × "))}</span>`,
    );
  }
  const stars = options.stars
    ? `<span class="stars stars-${options.stars}">${"★".repeat(options.stars)}</span>`
    : "";
  const metaBits: string[] = [];
  if (article.meta.points !== undefined) {
    metaBits.push(`▲ ${article.meta.points}`);
  }
  if (article.meta.comments !== undefined) {
    const label = `${article.meta.comments} comments`;
    metaBits.push(
      article.meta.commentsUrl && isSafeNavigationUrl(article.meta.commentsUrl)
        ? `<a href="${escapeHtml(article.meta.commentsUrl)}">${label}</a>`
        : label,
    );
  }
  const excerpt = excerptHtml(article, options);
  const canSummarize = hasSummarizableSource(article.excerpt, article.title);
  // 本文がある記事は従来の要約。材料が無い英語タイトルは、タイトルだけの1行訳。
  const translationText =
    summaryJa && canSummarize
      ? summaryJa
      : !canSummarize && titleJa && needsTitleTranslation(article)
        ? toTitleTranslationLine(titleJa)
        : "";
  const translation = translationText
    ? `<p class="article-translation"><span class="badge badge-ja">訳</span>${escapeHtml(translationText)}</p>`
    : "";
  return `
    <li class="article">
      ${stars}${renderAnchor("article-title", article.url, article.title)}
      ${badges.join("")}
      ${metaBits.length > 0 ? `<span class="article-meta">${metaBits.join(" · ")}</span>` : ""}
      ${translation}
      ${excerpt}
    </li>`;
}

function renderFeedSection(
  result: FeedResult,
  dedupedUrls: Set<string>,
  summaries: Map<string, string>,
  titleTranslations: Map<string, string>,
): string {
  const { feed } = result;
  if (result.error) {
    return `
  <section class="feed">
    <h2 class="section-title">${escapeHtml(feed.name)}</h2>
    <p class="feed-error">取得失敗: ${escapeHtml(result.error)}</p>
  </section>`;
  }
  const articles = result.articles.filter((a) => dedupedUrls.has(a.url));
  if (articles.length === 0) return "";
  const items = articles
    .map((a) => renderArticle(a, summaries.get(a.url), {}, titleTranslations.get(a.url)))
    .join("");
  return `
  <section class="feed">
    <h2 class="section-title">${escapeHtml(feed.name)}<span class="section-count">${articles.length}</span></h2>
    <ul class="articles">${items}</ul>
  </section>`;
}

/** ジャンル欄で最初から見せる件数。これを超えた分は <details> に畳む。 */
export const GENRE_VISIBLE_COUNT = 6;

function renderGenreSection(
  group: GenreGroup,
  summaries: Map<string, string>,
  titleTranslations: Map<string, string>,
): string {
  const rendered = group.articles.map((article) =>
    renderArticle(
      article,
      summaries.get(article.url),
      {
        stars: article.stars,
        showSource: true,
        clampExcerpt: true,
      },
      titleTranslations.get(article.url),
    ),
  );
  const visible = rendered.slice(0, GENRE_VISIBLE_COUNT).join("");
  const folded = rendered.slice(GENRE_VISIBLE_COUNT);
  const more =
    folded.length > 0
      ? `
    <details class="more-articles">
      <summary>残り${folded.length}件を表示</summary>
      <ul class="articles">${folded.join("")}</ul>
    </details>`
      : "";
  return `
  <section class="feed genre" style="--g: ${group.genre.color}">
    <h2 class="section-title"><svg class="genre-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${group.genre.icon}</svg>${escapeHtml(group.genre.label)}<span class="section-count">${group.articles.length}</span></h2>
    <ul class="articles">${visible}</ul>${more}
  </section>`;
}

/** ジャンル別レイアウトでは媒体セクションが消えるので、取得失敗はまとめて末尾に出す */
function renderFeedErrors(feedResults: FeedResult[]): string {
  const failed = feedResults.filter((result) => result.error);
  if (failed.length === 0) return "";
  const notes = failed
    .map((result) => `${escapeHtml(result.feed.name)}（${escapeHtml(result.error ?? "")}）`)
    .join("、");
  return `<p class="feed-errors">取得失敗: ${notes}</p>`;
}

export function renderDigest(data: DigestData, options: RenderOptions): string {
  const summaries = new Map(
    (data.aiSummary?.enSummaries ?? []).map((s) => [s.url, s.summaryJa]),
  );
  const titleTranslations = new Map<string, string>();
  for (const item of data.aiSummary?.titleTranslations ?? []) {
    if (!titleTranslations.has(item.url)) titleTranslations.set(item.url, item.titleJa);
  }
  const classifications = data.aiSummary?.classifications ?? [];
  let sections: string;
  if (classifications.length > 0) {
    // ジャンル別レイアウト（媒体横断）。
    // 今日の注目に出した記事はここでは繰り返さない。
    // URL は renderTopPicks と同じく文字列の完全一致で対応づける。
    const featuredUrls = new Set(
      (data.aiSummary?.topPicks ?? []).map((pick) => pick.url),
    );
    const genreArticles = data.articles.filter(
      (article) => !featuredUrls.has(article.url),
    );
    sections =
      groupByGenre(genreArticles, classifications)
        .map((group) => renderGenreSection(group, summaries, titleTranslations))
        .join("") + renderFeedErrors(data.feedResults);
  } else {
    // AI分類なしのフォールバック: 媒体別レイアウト。
    // 重複除去で統合された記事は「最初に載ったフィード」のセクションにだけ出す
    const firstOwner = new Map(
      data.articles.map((a) => [a.url, a.sources[0] ?? ""]),
    );
    sections = data.feedResults
      .map((result) =>
        renderFeedSection(
          result,
          new Set(
            data.articles
              .filter((a) => firstOwner.get(a.url) === result.feed.id)
              .map((a) => a.url),
          ),
          summaries,
          titleTranslations,
        ),
      )
      .join("");
  }

  const overview = data.aiSummary?.dailyOverview
    ? `<p class="overview">${escapeHtml(data.aiSummary.dailyOverview)}</p>`
    : "";
  const topPicks = data.aiSummary
    ? renderTopPicks(data.aiSummary, data.articles)
    : "";
  const generatedJst = new Date(data.generatedAt).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour12: false,
  });

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${securityMeta(true)}
<title>${escapeHtml(data.date)} | Tech Daily Digest</title>
<style>
:root {
  --paper: #f6f1e7;
  --card: #fffdf7;
  --ink: #211d18;
  --muted: #75695a;
  --accent: #c23a28;
  --rule: #d9cfbd;
  --rule-strong: #211d18;
  --mincho: "Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif JP", Georgia, serif;
  --gothic: "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", "Noto Sans JP", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #1a1712;
    --card: #221f19;
    --ink: #eae2d3;
    --muted: #9c917d;
    --accent: #e2593f;
    --rule: #3b352a;
    --rule-strong: #eae2d3;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: var(--gothic);
  font-size: 15px;
  line-height: 1.85;
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; text-decoration-color: color-mix(in srgb, var(--accent) 55%, transparent); text-underline-offset: 3px; }
a:hover { color: var(--accent); }
.sheet { max-width: 720px; margin: 0 auto; padding: 28px 20px 64px; }

header.masthead { text-align: center; padding: 18px 0 14px; border-bottom: 4px double var(--rule-strong); }
.masthead-date { font-family: var(--gothic); font-size: 12px; letter-spacing: .35em; color: var(--muted); text-transform: uppercase; }
.masthead h1 {
  margin: 6px 0 4px;
  font-family: var(--mincho);
  font-weight: 600;
  font-size: clamp(28px, 7vw, 40px);
  letter-spacing: .08em;
}
.masthead h1 .accent { color: var(--accent); }
.masthead-sub { font-size: 12px; color: var(--muted); letter-spacing: .18em; }

.comic { margin-top: 26px; }
.comic svg { display: block; width: 100%; height: auto; }

.overview {
  font-family: var(--mincho);
  font-size: 17px;
  line-height: 2.1;
  margin: 28px 2px 8px;
  padding-left: 14px;
  border-left: 3px solid var(--accent);
}

.section-title {
  font-family: var(--mincho);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: .12em;
  margin: 0 0 4px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--rule-strong);
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.section-count { font-family: var(--gothic); font-size: 11px; color: var(--muted); letter-spacing: .05em; }

section { margin-top: 40px; animation: rise .5s ease both; }
section:nth-of-type(1) { animation-delay: .05s; }
section:nth-of-type(2) { animation-delay: .12s; }
section:nth-of-type(3) { animation-delay: .19s; }
section:nth-of-type(4) { animation-delay: .26s; }
section:nth-of-type(5) { animation-delay: .33s; }
section:nth-of-type(6) { animation-delay: .40s; }
section:nth-of-type(7) { animation-delay: .47s; }
@keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { section { animation: none; } }

.picks { list-style: none; margin: 0; padding: 0; }
.pick {
  display: flex;
  gap: 16px;
  padding: 18px 16px;
  margin-top: 14px;
  background: var(--card);
  border: 1px solid var(--rule);
  border-top: 3px solid var(--accent);
}
.pick-no {
  font-family: var(--mincho);
  font-size: 30px;
  line-height: 1;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.pick-title { font-family: var(--mincho); font-size: 17px; font-weight: 600; line-height: 1.7; }
.pick-reason { margin: 6px 0 4px; color: var(--muted); font-size: 13.5px; }
.pick-source { font-size: 11px; color: var(--accent); letter-spacing: .1em; }

.articles { list-style: none; margin: 0; padding: 0; }
.article { padding: 14px 2px; border-bottom: 1px dotted var(--rule); }
.article-title { font-weight: 600; }
.article-meta { margin-left: 10px; font-size: 12px; color: var(--muted); white-space: nowrap; }
.article-excerpt { margin: 4px 0 0; font-size: 13px; color: var(--muted); line-height: 1.8; }
/* ジャンル欄の抜粋だけ。全文は DOM に残す。今日の注目（.pick-reason）と日次概況（.overview）は対象外。 */
.excerpt-clamp {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.excerpt-clamp.excerpt-clamp-3 {
  -webkit-line-clamp: 3;
  line-clamp: 3;
}
.article-translation { margin: 4px 0 0; font-size: 13.5px; line-height: 1.8; }
.badge {
  display: inline-block;
  margin-left: 8px;
  padding: 0 6px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-size: 10.5px;
  letter-spacing: .08em;
  vertical-align: 2px;
  border-radius: 2px;
}
.badge-ja { margin: 0 6px 0 0; vertical-align: 1px; }
.badge-source { border-color: color-mix(in srgb, var(--muted) 55%, transparent); color: var(--muted); }
.feed-error { color: var(--muted); font-size: 13px; }
.feed-errors { margin-top: 36px; font-size: 12px; color: var(--muted); }

.genre { --g-disp: var(--g); }
@media (prefers-color-scheme: dark) {
  .genre { --g-disp: color-mix(in srgb, var(--g) 55%, #f0e8d8); }
}
.genre .section-title { color: var(--g-disp); border-bottom-color: color-mix(in srgb, var(--g-disp) 60%, transparent); align-items: center; }
.genre .section-count { color: var(--muted); }
.genre-icon { width: 19px; height: 19px; flex-shrink: 0; }
.more-articles { margin: 0; }
.more-articles summary {
  display: list-item;
  list-style-position: inside;
  cursor: pointer;
  padding: 14px 2px;
  color: var(--muted);
  font-size: 13px;
  font-weight: 400;
  letter-spacing: .06em;
}
.more-articles summary:hover { color: var(--accent); }
.more-articles summary::-webkit-details-marker { color: currentColor; }
.more-articles summary::marker { color: currentColor; }
.more-articles[open] summary { border-bottom: 1px dotted var(--rule); }
.stars { font-size: 11.5px; letter-spacing: 2px; margin-right: 8px; color: var(--accent); vertical-align: 1.5px; }
.stars-1 { color: var(--muted); opacity: .55; }
.pick-thumb {
  width: 108px;
  height: 76px;
  object-fit: cover;
  border: 1px solid var(--rule);
  border-radius: 2px;
  flex-shrink: 0;
  align-self: center;
}
@media (max-width: 480px) { .pick-thumb { width: 80px; height: 60px; } }

footer {
  margin-top: 56px;
  padding-top: 14px;
  border-top: 4px double var(--rule-strong);
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--muted);
  letter-spacing: .06em;
}
</style>
</head>
<body>
<div class="sheet">
  <header class="masthead">
    <div class="masthead-date">${escapeHtml(formatDateJa(data.date))}</div>
    <h1>Tech Daily <span class="accent">Digest</span></h1>
    <div class="masthead-sub">毎朝の技術情報、一枚に。</div>
  </header>
  ${renderComicStrip(data)}
  ${overview}
  ${topPicks}
  ${sections}
  <footer>
    <a href="${escapeHtml(options.archiveIndexHref)}">アーカイブ</a>
    <span>生成: ${escapeHtml(generatedJst)}</span>
  </footer>
</div>
<script>${THUMB_ERROR_SCRIPT}</script>
</body>
</html>
`;
}

/** アーカイブ一覧ページ（日付リンクの単純なリスト） */
export function renderArchiveIndex(dates: string[]): string {
  const items = [...dates]
    .sort()
    .reverse()
    .map(
      (date) =>
        `<li><a href="${escapeHtml(date)}.html">${escapeHtml(formatDateJa(date))}</a></li>`,
    )
    .join("\n      ");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${securityMeta(false)}
<title>アーカイブ | Tech Daily Digest</title>
<style>
:root { --paper: #f6f1e7; --ink: #211d18; --accent: #c23a28; --rule: #211d18; }
@media (prefers-color-scheme: dark) { :root { --paper: #1a1712; --ink: #eae2d3; --accent: #e2593f; --rule: #eae2d3; } }
body { margin: 0; background: var(--paper); color: var(--ink); font-family: "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", sans-serif; line-height: 2; }
.sheet { max-width: 720px; margin: 0 auto; padding: 40px 20px; }
h1 { font-family: "Hiragino Mincho ProN", "Yu Mincho", Georgia, serif; letter-spacing: .1em; border-bottom: 4px double var(--rule); padding-bottom: 10px; }
a { color: inherit; text-underline-offset: 3px; }
a:hover { color: var(--accent); }
ul { list-style: none; padding: 0; }
</style>
</head>
<body>
<div class="sheet">
  <h1>アーカイブ</h1>
  <p><a href="../">← 今日のダイジェスト</a></p>
  <ul>
      ${items}
  </ul>
</div>
</body>
</html>
`;
}
