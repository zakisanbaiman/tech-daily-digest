import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const parse = vi.hoisted(() => vi.fn());

vi.mock("openai", () => {
  class OpenAI {
    responses = { parse };
  }
  return { default: OpenAI };
});

vi.mock("openai/helpers/zod", () => ({
  zodTextFormat: (schema: unknown, name: string) => ({ schema, name }),
}));

import { pickCharacter } from "../comic.js";
import { escapeHtml, renderDigest } from "../render.js";
import { summarize } from "../summarize.js";
import {
  TITLE_TRANSLATION_MAX_CHARS,
  needsTitleTranslation,
  selectTitleTranslations,
  toTitleTranslationLine,
} from "../summarySource.js";
import type { AiSummary, Article, DigestData } from "../types.js";

const COLD_FRAME =
  "I built Coldframe, a honeypot that pretends to be a supermarket refrigeration controller. Inspired by recent attacks, it records what people try against a convincing fake.";

const SECRET = "sk-testsecretvalue";

function article(partial: Pick<Article, "url" | "title"> & Partial<Article>): Article {
  return {
    sources: ["hackernews"],
    sourceNames: ["Hacker News"],
    publishedAt: null,
    excerpt: "",
    lang: "en",
    meta: {},
    ...partial,
  };
}

const english = article({
  url: "https://example.com/sabotage",
  title: "Silently degrading the model's capabilities is sabotage",
  meta: {
    points: 670,
    comments: 278,
    commentsUrl: "https://news.ycombinator.com/item?id=50678901",
  },
});
const gmail = article({
  url: "https://example.com/gmail-send-as",
  title: 'Gmail "Send as" ends January 2027',
  meta: { points: 295, comments: 80, commentsUrl: "https://news.ycombinator.com/item?id=2" },
});
const lua = article({
  url: "https://example.com/lua",
  title: "Lua as a Query Language",
});
const japanese = article({
  url: "https://example.com/ja",
  title: "さくらインターネットの新サービス",
  lang: "ja",
  sources: ["publickey"],
  sourceNames: ["Publickey"],
});
const mixed = article({
  url: "https://example.com/mixed",
  title: "Rustの所有権を図で理解する",
  lang: "ja",
  sources: ["zenn"],
  sourceNames: ["Zenn"],
});
const rich = article({
  url: "https://example.com/coldframe",
  title: "Show HN: Coldframe, a honeypot that poses as a supermarket fridge controller",
  excerpt: COLD_FRAME,
});

const grounded = "スーパーの冷蔵設備を装うハニーポットの紹介です。";
const titleLine = "モデルの能力を黙って下げるのは<妨害>だ。";
const titleWithExtra = `${titleLine}議論は白熱している。`;
const speculated = "本文が無いのに内容を推測した要約です。";

function digest(articles: Article[], aiSummary: AiSummary | null): DigestData {
  return {
    date: "2026-11-29",
    generatedAt: "2026-11-29T22:00:00.000Z",
    feedResults: [
      {
        feed: {
          id: "hackernews",
          name: "Hacker News",
          url: "https://hnrss.org/frontpage",
          lang: "en",
          maxItems: 15,
        },
        articles: articles.filter((item) => item.sources.includes("hackernews")),
      },
      {
        feed: {
          id: "publickey",
          name: "Publickey",
          url: "https://www.publickey1.jp/atom.xml",
          lang: "ja",
          maxItems: 10,
        },
        articles: articles.filter((item) => item.sources.includes("publickey")),
      },
      {
        feed: {
          id: "zenn",
          name: "Zenn",
          url: "https://zenn.dev/feed",
          lang: "ja",
          maxItems: 10,
        },
        articles: articles.filter((item) => item.sources.includes("zenn")),
      },
    ],
    articles,
    aiSummary,
  };
}

function articleBlock(html: string, title: string): string {
  const needle = escapeHtml(title);
  const start = html.indexOf(needle);
  expect(start, title).toBeGreaterThanOrEqual(0);
  return html.slice(start, html.indexOf("</li>", start));
}

function summary(partial: Partial<AiSummary> = {}): AiSummary {
  const articles = [english, gmail, lua, japanese, mixed, rich];
  return {
    dailyOverview: "英語の見出しが目立つ一日でした。",
    topPicks: [],
    enSummaries: [{ url: rich.url, summaryJa: grounded }],
    classifications: articles.map((item) => ({
      url: item.url,
      genre: "misc" as const,
      stars: 1,
    })),
    ...partial,
  };
}

describe("タイトル訳の対象", () => {
  it("抜粋が無い英語タイトルだけを訳す", () => {
    expect(needsTitleTranslation(english)).toBe(true);
    expect(needsTitleTranslation(gmail)).toBe(true);
    expect(needsTitleTranslation({ title: "Computer Disease (2020)", excerpt: "" })).toBe(true);
    expect(needsTitleTranslation(japanese)).toBe(false);
    expect(needsTitleTranslation(mixed)).toBe(false);
    expect(needsTitleTranslation({ title: "ｺﾝﾋﾟｭｰﾀ", excerpt: "" })).toBe(false);
    expect(needsTitleTranslation({ title: "2020", excerpt: "" })).toBe(false);
    expect(needsTitleTranslation(rich)).toBe(false);
    expect(
      needsTitleTranslation({
        title: "GitHub New pull request overview page in public preview",
        excerpt: "GitHub New pull request overview page in public preview",
      }),
    ).toBe(true);
  });

  it("日本語になっていない出力と、タイトルを超えた2文目は捨てる", () => {
    expect(toTitleTranslationLine("sabotage")).toBe("");
    expect(toTitleTranslationLine("   ")).toBe("");
    expect(toTitleTranslationLine(`言語\u0000モデルは圧縮である。補足は捨てる。`)).toBe(
      "言語 モデルは圧縮である。",
    );
    expect(toTitleTranslationLine("言語モデルは圧縮である．補足は捨てる。")).toBe(
      "言語モデルは圧縮である．",
    );
    const long = `${"あ".repeat(TITLE_TRANSLATION_MAX_CHARS + 30)}。余計。`;
    expect(toTitleTranslationLine(long)).toBe(`${"あ".repeat(TITLE_TRANSLATION_MAX_CHARS)}…`);
  });

  it("日本語タイトル・本文がある記事・実在しない URL の訳は残さない", () => {
    const selected = selectTitleTranslations(
      [english, japanese, mixed, rich, lua],
      [
        { url: english.url, titleJa: titleWithExtra },
        { url: english.url, titleJa: "二件目は捨てる。" },
        { url: japanese.url, titleJa: "日本語見出しの訳は出さない。" },
        { url: mixed.url, titleJa: "混在見出しの訳は出さない。" },
        { url: rich.url, titleJa: "本文があるのでタイトル訳は出さない。" },
        { url: "https://example.com/missing", titleJa: "一覧に無い。" },
        { url: lua.url, titleJa: "Lua as a Query Language" },
      ],
    );
    expect(selected).toEqual([{ url: english.url, titleJa: titleLine }]);
  });
});

describe("タイトル訳の表示", () => {
  const articles = [english, gmail, japanese, mixed, rich];

  it("英語タイトルだけの記事に訳を出し、日本語タイトルには出さない", () => {
    const html = renderDigest(
      digest(
        articles,
        summary({
          enSummaries: [
            { url: english.url, summaryJa: speculated },
            { url: rich.url, summaryJa: grounded },
          ],
          titleTranslations: [
            { url: english.url, titleJa: titleWithExtra },
            { url: gmail.url, titleJa: "Gmailの「Send as」は2027年1月に終わる。提供元の都合です。" },
            { url: japanese.url, titleJa: "日本語見出しの訳は出さない。" },
            { url: mixed.url, titleJa: "混在見出しの訳は出さない。" },
            { url: rich.url, titleJa: "本文があるのでタイトル訳は出さない。" },
          ],
        }),
      ),
      { archiveIndexHref: "./" },
    );
    const englishBlock = articleBlock(html, english.title);
    const gmailBlock = articleBlock(html, gmail.title);
    const japaneseBlock = articleBlock(html, japanese.title);
    const mixedBlock = articleBlock(html, mixed.title);
    const richBlock = articleBlock(html, rich.title);

    expect(englishBlock).toContain("Hacker News");
    expect(englishBlock).toContain("▲ 670");
    expect(englishBlock).toContain(
      '<a href="https://news.ycombinator.com/item?id=50678901">278 comments</a>',
    );
    expect(englishBlock).toContain(
      `<p class="article-translation"><span class="badge badge-ja">訳</span>${escapeHtml(titleLine)}</p>`,
    );
    expect(englishBlock).not.toContain("議論は白熱");
    expect(englishBlock).not.toContain(speculated);
    expect(englishBlock).not.toContain("<妨害>");
    expect(englishBlock).not.toContain("article-excerpt");

    expect(gmailBlock).toContain("▲ 295");
    expect(gmailBlock).toContain(
      `<p class="article-translation"><span class="badge badge-ja">訳</span>Gmailの「Send as」は2027年1月に終わる。</p>`,
    );
    expect(gmailBlock).not.toContain("提供元の都合");

    expect(japaneseBlock).not.toContain("訳");
    expect(japaneseBlock).not.toContain("日本語見出しの訳は出さない");
    expect(mixedBlock).not.toContain("訳");
    expect(mixedBlock).not.toContain("混在見出しの訳は出さない");

    expect(richBlock).toContain(
      `<p class="article-translation"><span class="badge badge-ja">訳</span>${grounded}</p>`,
    );
    expect(richBlock).toContain(COLD_FRAME);
    expect(richBlock).not.toContain("タイトル訳は出さない");

    expect(html).not.toMatch(/\son\w+=/i);
    expect(html).toContain("script-src 'sha256-");
    expect(html).not.toContain("script-src 'unsafe-inline'");
  });

  it("分類が無い媒体別レイアウトでも同じ訳を出す", () => {
    const html = renderDigest(
      digest([english], summary({ classifications: [], titleTranslations: [{ url: english.url, titleJa: titleLine }] })),
      { archiveIndexHref: "archive/" },
    );
    expect(articleBlock(html, english.title)).toContain(
      `<p class="article-translation"><span class="badge badge-ja">訳</span>${escapeHtml(titleLine)}</p>`,
    );
    expect(html).not.toContain("script-src 'unsafe-inline'");
  });

  it("訳として使えない出力の記事は、訳が無いときと同じ表示になる", () => {
    const today = summary();
    const invalid = summary({
      titleTranslations: [
        { url: english.url, titleJa: "NOT-A-TRANSLATION" },
        { url: japanese.url, titleJa: "出してはいけない訳。" },
        { url: gmail.url, titleJa: "   " },
      ],
    });
    const todayHtml = renderDigest(digest(articles, today), { archiveIndexHref: "./" });
    const invalidHtml = renderDigest(digest(articles, invalid), { archiveIndexHref: "./" });
    expect(articleBlock(invalidHtml, english.title)).toBe(articleBlock(todayHtml, english.title));
    expect(articleBlock(invalidHtml, japanese.title)).toBe(articleBlock(todayHtml, japanese.title));
    expect(articleBlock(invalidHtml, gmail.title)).toBe(articleBlock(todayHtml, gmail.title));
    expect(articleBlock(invalidHtml, english.title)).not.toContain("訳");
    expect(invalidHtml).not.toContain("NOT-A-TRANSLATION");
    expect(invalidHtml).not.toContain("出してはいけない");
  });
});

describe("summarize のタイトル訳", () => {
  const speaker = pickCharacter("2026-11-29");
  const articles = [english, gmail, lua, japanese, mixed, rich];
  const originalKey = process.env["OPENAI_API_KEY"];

  beforeEach(() => {
    process.env["OPENAI_API_KEY"] = SECRET;
    parse.mockReset();
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = originalKey;
    vi.restoreAllMocks();
  });

  function validModelOutput(titleTranslations: { url: string; titleJa: string }[]) {
    return {
      dailyOverview: "英語の見出しが目立つ一日でした。",
      topPicks: [],
      enSummaries: [
        { url: english.url, summaryJa: speculated },
        { url: rich.url, summaryJa: grounded },
      ],
      titleTranslations,
      classifications: articles.map((item) => ({
        url: item.url,
        genre: "misc",
        stars: 1,
      })),
      comicQuip: "きょうは見出しが多い日だ！",
    };
  }

  it("本文要約と同じ1回の呼び出しでタイトル訳を受け取り、不正な項目だけ落とす", async () => {
    parse.mockResolvedValue({
      output_parsed: validModelOutput([
        { url: english.url, titleJa: `モデルの能力を黙って\u0000下げるのは妨害だ。議論は白熱している。` },
        { url: english.url, titleJa: "二件目は捨てる。" },
        { url: gmail.url, titleJa: "Gmailの「Send as」は2027年1月に終わる。提供元の都合です。" },
        { url: lua.url, titleJa: "Lua as a Query Language" },
        { url: japanese.url, titleJa: "日本語見出しの訳は出さない。" },
        { url: mixed.url, titleJa: "混在見出しの訳は出さない。" },
        { url: rich.url, titleJa: "本文があるのでタイトル訳は出さない。" },
        { url: "https://example.com/missing", titleJa: "一覧に無い。" },
      ]),
    });

    const result = await summarize(articles, speaker);
    expect(parse).toHaveBeenCalledTimes(1);
    const call = parse.mock.calls[0]?.[0] as {
      model: string;
      input: { role: string; content: string }[];
      text: { format: { name: string; schema: { safeParse: (data: unknown) => { success: boolean } } } };
    };
    expect(call.model).toBe("gpt-5.6-luna");
    expect(call.text.format.name).toBe("digest_summary");
    const user = call.input.find((message) => message.role === "user");
    const content = user?.content ?? "";
    expect(content).toContain("enSummaries");
    expect(content).toContain("titleTranslations");
    const list = JSON.parse(content.slice(content.lastIndexOf("\n[") + 1)) as {
      title: string;
      translateTitle?: boolean;
      excerpt?: string;
    }[];
    const byTitle = new Map(list.map((item) => [item.title, item]));
    expect(byTitle.get(english.title)?.translateTitle).toBe(true);
    expect(byTitle.get(english.title)?.excerpt).toBeUndefined();
    expect(byTitle.get(gmail.title)?.translateTitle).toBe(true);
    expect(byTitle.get(lua.title)?.translateTitle).toBe(true);
    expect(byTitle.get(japanese.title)?.translateTitle).toBeUndefined();
    expect(byTitle.get(mixed.title)?.translateTitle).toBeUndefined();
    expect(byTitle.get(rich.title)?.translateTitle).toBeUndefined();
    expect(byTitle.get(rich.title)?.excerpt).toContain("honeypot");

    const schema = call.text.format.schema;
    expect(schema.safeParse(validModelOutput([])).success).toBe(true);
    expect(schema.safeParse({ titleTranslations: "nope" }).success).toBe(false);
    const wrongType = validModelOutput([]);
    wrongType.titleTranslations = [{ url: english.url, titleJa: 1 as unknown as string }];
    expect(schema.safeParse(wrongType).success).toBe(false);

    expect(result?.enSummaries).toEqual([{ url: rich.url, summaryJa: grounded }]);
    expect(result?.titleTranslations).toEqual([
      { url: english.url, titleJa: "モデルの能力を黙って 下げるのは妨害だ。" },
      { url: gmail.url, titleJa: "Gmailの「Send as」は2027年1月に終わる。" },
    ]);

    const html = renderDigest(digest(articles, result), { archiveIndexHref: "./" });
    expect(articleBlock(html, english.title)).toContain(
      `<p class="article-translation"><span class="badge badge-ja">訳</span>モデルの能力を黙って 下げるのは妨害だ。</p>`,
    );
    expect(articleBlock(html, gmail.title)).toContain("Gmailの「Send as」は2027年1月に終わる。");
    expect(articleBlock(html, lua.title)).not.toContain("訳");
    expect(articleBlock(html, japanese.title)).not.toContain("訳");
    expect(articleBlock(html, mixed.title)).not.toContain("訳");
    expect(articleBlock(html, rich.title)).toContain(grounded);
    expect(html).not.toContain(speculated);
    expect(html).not.toContain("議論は白熱");
    expect(html).not.toContain("提供元の都合");
    expect(html).not.toContain(SECRET);
  });

  it("API が失敗したら null を返し、記事は訳なしのいままでどおりになる", async () => {
    parse.mockRejectedValue(new Error(`request failed ${SECRET}`));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await summarize([english, japanese], speaker);
    expect(result).toBeNull();
    const logged = error.mock.calls.flat().join(" ");
    expect(logged).not.toContain(SECRET);
    expect(logged).toContain("sk-[redacted]");

    const html = renderDigest(digest([english, japanese], result), { archiveIndexHref: "./" });
    const today = renderDigest(digest([english, japanese], null), { archiveIndexHref: "./" });
    expect(articleBlock(html, english.title)).toBe(articleBlock(today, english.title));
    expect(articleBlock(html, english.title)).toContain("▲ 670");
    expect(articleBlock(html, english.title)).not.toContain("訳");
    expect(articleBlock(html, japanese.title)).not.toContain("訳");
    expect(html).not.toContain(SECRET);
    expect(html).not.toContain("request failed");
    expect(html).not.toContain("sk-[redacted]");
  });

  it("スキーマに合わない出力は捨て、エラー文をページに出さない", async () => {
    parse.mockResolvedValue({ output_parsed: { titleTranslations: "nope" } });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await summarize([english], speaker);
    expect(result).toBeNull();
    expect(error).toHaveBeenCalledWith("[summarize] invalid structured output");
    expect(error.mock.calls.flat().join(" ")).not.toContain(SECRET);

    const html = renderDigest(digest([english], result), { archiveIndexHref: "./" });
    expect(articleBlock(html, english.title)).toContain(escapeHtml(english.title));
    expect(articleBlock(html, english.title)).not.toContain("訳");
    expect(html).not.toContain("invalid structured output");
    expect(html).not.toContain("nope");
  });
});
