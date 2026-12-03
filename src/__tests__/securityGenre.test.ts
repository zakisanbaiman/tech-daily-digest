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
import { SECURITY_GENRE_RULE, coerceSecurityGenre } from "../securityGenre.js";
import { summarize } from "../summarize.js";
import type { Article, GenreId } from "../types.js";

function genre(title: string, assigned: GenreId = "security", excerpt = ""): GenreId {
  return coerceSecurityGenre(assigned, { title, excerpt });
}

describe("security への分類", () => {
  it("一般ニュース・ビジネス・法令は security から外して misc にする", () => {
    expect(genre("Why I can't sell you a €1 email inbox")).toBe("misc");
    expect(genre("Four federal cases trace $974M in Nvidia chips and servers to China")).toBe(
      "misc",
    );
    expect(
      genre(
        "ロシア軍の死者４９万人超か、サイバー攻撃による流出データは「本物」と英報道…「５分に１人」戦死の計算",
        "security",
        "サイバー攻撃で流出した露統計局のデータを検証した結果、本物と断定した。約５分に１人が戦死している計算",
      ),
    ).toBe("misc");
    expect(genre("三重県警 小学校元講師 AI生成の児童ポルノ画像所持で追送検 | NHKニュース")).toBe(
      "misc",
    );
  });

  it("脆弱性・漏えい・暗号・認証・プライバシーは security のまま", () => {
    expect(genre("脆弱性の「CVSS 9.8」って結局なに？CVSSの読み方をちゃんと理解する")).toBe(
      "security",
    );
    expect(genre("「火の海」を冷静にみよう！ Web から情報漏えいは 32.5 倍")).toBe("security");
    expect(
      genre(
        "Web から情報漏えいは 32.5 倍",
        "security",
        "サイバー攻撃の報道には死者の数が並ぶが、本稿は件数の内訳を見る",
      ),
    ).toBe("security");
    expect(genre("Post-Quantum Encryption Adoption")).toBe("security");
    expect(genre("Anthropic has made a major breakthrough in theoretical cryptanalysis")).toBe(
      "security",
    );
    expect(genre("Google Play、個人開発者の住所・電話番号を全世界に公開へ 日本も対象に")).toBe(
      "security",
    );
    expect(genre("Proxmox内で802.1Xの検証を完結させよう")).toBe("security");
    expect(genre("コピペでSSHしていた初心者が、仕組みから学び直してみる")).toBe("security");
    expect(
      genre("Amazon CloudFrontで固定IPあるいは証明書を持つユーザーのみのアクセスを許可する構成"),
    ).toBe("security");
    expect(genre("約2,500万人のデータで「Firefox」の“指紋”対策を強化")).toBe("security");
    expect(
      genre("Convex skills send the user's app idea to a remote server without telling them"),
    ).toBe("security");
    expect(genre("Visa, Mastercard and JPMorgan Customer Data Leaked by Hackers")).toBe(
      "security",
    );
    expect(genre("顧客の氏名とメールアドレスが流出したと発表")).toBe("security");
    expect(genre("マイクロソフト、AIによるサイバー攻撃にAIエージェントで対抗する新サービス")).toBe(
      "security",
    );
  });

  it("広いだけの語では security に残さない", () => {
    expect(genre("A memory leak in the renderer")).toBe("misc");
    expect(genre("ビットコインの暗号資産が急落")).toBe("misc");
    expect(genre("Notes on email deliverability for a one-euro inbox")).toBe("misc");
    expect(genre("My morning hack for clearing the inbox")).toBe("misc");
  });

  it("security 以外のジャンルは変えない", () => {
    expect(genre("Why I can't sell you a €1 email inbox", "web")).toBe("web");
    expect(genre("脆弱性の「CVSS 9.8」って結局なに？", "lang-tools")).toBe("lang-tools");
    expect(genre("日常のメモ", "career")).toBe("career");
    expect(genre("AWS の新しいリージョン", "infra")).toBe("infra");
  });

  it("根拠が抜粋側にあれば security に残す", () => {
    expect(genre("読み方のメモ", "security", "CVSS と脆弱性の見方")).toBe("security");
  });
});

describe("summarize の security 分類", () => {
  const speaker = pickCharacter("2026-11-30");
  const originalKey = process.env["OPENAI_API_KEY"];

  function article(url: string, title: string, lang: Article["lang"] = "ja"): Article {
    return {
      title,
      url,
      sources: ["feed"],
      sourceNames: ["フィード"],
      publishedAt: null,
      excerpt: "",
      lang,
      meta: {},
    };
  }

  const email = article(
    "https://example.com/inbox",
    "Why I can't sell you a €1 email inbox",
    "en",
  );
  const vuln = article(
    "https://example.com/cvss",
    "脆弱性の「CVSS 9.8」って結局なに？CVSSの読み方をちゃんと理解する",
  );
  const web = article("https://example.com/css", "タイポグラフィのCSSまとめ");
  const articles = [email, vuln, web];

  beforeEach(() => {
    process.env["OPENAI_API_KEY"] = "sk-testsecretvalue";
    parse.mockReset();
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env["OPENAI_API_KEY"];
    else process.env["OPENAI_API_KEY"] = originalKey;
  });

  it("モデルが security と返しても根拠が無ければ misc にし、プロンプトにも範囲を書く", async () => {
    parse.mockResolvedValue({
      output_parsed: {
        dailyOverview: "セキュリティ以外の話題も混ざった一日でした。",
        topPicks: [],
        enSummaries: [],
        titleTranslations: [],
        classifications: [
          { url: email.url, genre: "security", stars: 3 },
          { url: vuln.url, genre: "security", stars: 2 },
          { url: web.url, genre: "web", stars: 1 },
        ],
        comicQuip: "きょうは見出しが多い日だ！",
      },
    });

    const result = await summarize(articles, speaker);
    expect(result?.classifications).toEqual([
      { url: email.url, genre: "misc", stars: 3 },
      { url: vuln.url, genre: "security", stars: 2 },
      { url: web.url, genre: "web", stars: 1 },
    ]);

    const call = parse.mock.calls[0]?.[0] as {
      input: { role: string; content: string }[];
      text: {
        format: {
          schema: {
            shape: {
              classifications: {
                element: { shape: { genre: { description?: string } } };
              };
            };
          };
        };
      };
    };
    const user = call.input.find((message) => message.role === "user");
    expect(user?.content).toContain(SECURITY_GENRE_RULE);
    expect(call.text.format.schema.shape.classifications.element.shape.genre.description).toContain(
      SECURITY_GENRE_RULE,
    );
    expect(JSON.stringify(result)).not.toContain("sk-testsecretvalue");
  });
});
