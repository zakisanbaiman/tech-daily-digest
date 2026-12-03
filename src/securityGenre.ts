import type { Article, GenreId } from "./types.js";

/**
 * 分類プロンプトとスキーマの両方に載せる、security の範囲。
 * ラベルが「セキュリティ」だけのとき、モデルは軍事・事件・ビジネス・法令を
 * 最も近い枠として security に入れていた。
 */
export const SECURITY_GENRE_RULE =
  "security は情報セキュリティに限る（脆弱性、情報漏えい、暗号・暗号解析、認証、開発者や利用者のプライバシー）。これらに当てはまる記事は security にし、一般ニュース、ビジネス、法令・訴訟、輸出規制、軍事・地政学は security にせず misc にする。";

/**
 * タイトルと抜粋に、情報セキュリティだと分かる語があるか。
 * email / server / data / leak / 暗号 / security のような広い語だけでは一致させない。
 * サイバー攻撃や「流出」だけのときは、死者・送検・連邦事件などの一般ニュース語があれば捨てる。
 */
const STRONG_PATTERNS: readonly RegExp[] = [
  /脆弱性|情報漏えい|情報漏洩|情報流出|漏えい|漏洩/,
  /ポスト量子|量子暗号|暗号解析|暗号化/,
  /認証|パスワード|パスキー|コード署名|証明書|サンドボックス/,
  /プライバシー|個人情報|住所・電話番号|氏名・電話番号|指紋|フィンガープリント/,
  /マルウェア|ランサムウェア|ランサム|フィッシング|不正アクセス|ゼロデイ/,
  /サイバー事故|セキュリティ事故/,
  /迷惑メール|詐欺メール/,
  /\bvulnerabilit|\bcve-\d{4}-\d+|\bcvss\b|\brce\b|\bexploits?\b|\bexploited\b|\bexploitation\b/,
  /\bpre-auth\b|\bzero-day\b|\b0-day\b/,
  /\bmalware\b|\bransomware\b|\bphishing\b/,
  /\bcryptanalysis\b|\bcryptograph|\bencryption\b|\bencrypted\b|\bpost-quantum\b/,
  /\boauth\b|\bauthentication\b|\bauthorization\b|\bpasskeys?\b|\bpasswords?\b|\bcredentials?\b/,
  /\bprivate keys?\b|\b802\.1x\b|\bcode signing\b|\bssh\b/,
  /\bdata breach\b|\bbreach(?:ed|es)?\b|\bleaked\b/,
  /\bprivacy\b|\bpersonal data\b|\bpii\b|\bwithout telling\b/,
  /\bxss\b|\bcsrf\b|\bsqli\b|\bsql injection\b|\bwaf\b/,
  /\bsandbox(?:es|ed)?\b|\bunpatched\b|\bfingerprint/,
  /\bsecurity (?:incident|advisory|update|response|patch|vulnerabilit)/,
];

const WEAK_PATTERNS: readonly RegExp[] = [
  /サイバー攻撃/,
  /データ流出|流出データ|が流出|流出した/,
  /\bhackers?\b|\bhacked\b/,
];

/** 弱い一致を打ち消す。脆弱性や漏えい分析の語がある記事はこちらでは落とさない。 */
const GENERAL_NEWS =
  /戦死|死者|県警|送検|逮捕|起訴|児童ポルノ|\bindicted\b|\bfederal cases?\b|\bwire fraud\b/;

function topicText(title: string, excerpt: string): string {
  return `${title}\n${excerpt}`.normalize("NFKC").toLowerCase();
}

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

function isTechnicalSecurityTopic(title: string, excerpt: string): boolean {
  const text = topicText(title, excerpt);
  if (matchesAny(text, STRONG_PATTERNS)) return true;
  if (GENERAL_NEWS.test(text)) return false;
  return matchesAny(text, WEAK_PATTERNS);
}

/** security 以外はそのまま返す。根拠が無ければ misc に落とす。 */
export function coerceSecurityGenre(
  genre: GenreId,
  article: Pick<Article, "title" | "excerpt">,
): GenreId {
  if (genre !== "security") return genre;
  return isTechnicalSecurityTopic(article.title, article.excerpt) ? "security" : "misc";
}
