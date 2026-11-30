export interface FeedConfig {
  id: string;
  name: string;
  url: string;
  lang: "ja" | "en";
  maxItems: number;
}

export interface Article {
  title: string;
  url: string;
  /** 掲載元フィードID。重複除去で複数フィードに載った記事は統合される */
  sources: string[];
  sourceNames: string[];
  publishedAt: string | null;
  excerpt: string;
  lang: "ja" | "en";
  meta: {
    points?: number;
    comments?: number;
    commentsUrl?: string;
  };
}

export interface FeedResult {
  feed: FeedConfig;
  articles: Article[];
  error?: string;
}

export type GenreId =
  | "ai-llm"
  | "web"
  | "infra"
  | "security"
  | "lang-tools"
  | "career"
  | "science"
  | "misc";

export interface ArticleClassification {
  url: string;
  genre: GenreId;
  /** おすすめ度 1〜3（3が必読） */
  stars: number;
}

export interface AiSummary {
  dailyOverview: string;
  topPicks: { url: string; reason: string; imageUrl?: string }[];
  enSummaries: { url: string; summaryJa: string }[];
  /**
   * 抜粋が無く、タイトルが英語の記事だけの、タイトルの短い日本語訳。
   * 本文の要約（enSummaries）とは別。API 失敗時や対象外の記事では付かない。
   */
  titleTranslations?: { url: string; titleJa: string }[];
  classifications: ArticleClassification[];
  /** 冒頭1コマ漫画のセリフ（その日の担当キャラの口調で書かれる） */
  comicQuip?: string;
}

export interface DigestData {
  /** JST の日付 (YYYY-MM-DD) */
  date: string;
  generatedAt: string;
  feedResults: FeedResult[];
  articles: Article[];
  aiSummary: AiSummary | null;
}
