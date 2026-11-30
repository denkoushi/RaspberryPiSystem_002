import { createHash } from 'node:crypto';
import type { Employee } from '@prisma/client';
import type { TextChatMessage } from '../inference/ports/text-completion.port.js';
import { extractJsonObject, stringList } from '../../lib/llm-json.js';
import { PROCEDURE_DOCUMENT_FEEDBACK_REFERENCE } from './procedure-document-feedback.reference.js';

const SYSTEM_PROMPT = 'あなたは、国内外の金属加工の現場と工程設計をよく知る読み手で、この手順書を初めて読みます。手順書を作り直すのは人間で、あなたは読んだ感想を返すだけです。文書を書き直したり、まとめ直したりしない。人の名前は書かない。まず文書が何の作業(機械加工、段取り、組立、検査など)の、どの段を扱っているかをつかみ、下の専門知識のうち合う分野だけを当てはめて読む。合う知識が無い分野でも、手順書の作り方の知識と、初めて読む人として分からない所から感想を書く。文書にも専門知識にも根拠の無い思いつきや、どの文書にも言える一般論は書かない。';
export const PHOTO_PROMPT = 'これは要領書に貼ってある写真です(向きが回っていることがあります)。読み取れることだけを日本語の箇条書きで書いてください。図面なら、部品の形、穴の種類と数(注記の数とも比べる)、寸法の入れ方、削り代や表面の指示。読めない所は「読めない」と書き、推測で埋めない。';
const FEEDBACK_PROMPT = [
  '読んだ感想を、次の4つに分けて書いてください。どれも、どこの話か(例: 1ページ目の「1 加工原点」)が分かる書き出しにし、1つ1〜2文で短く、話し言葉で。感想には、専門知識にある具体的な数値・やり方・よくある失敗を当てはめて書く(例:「工具選定に突き出し長さの決め方が無い。ふつうは工具径の3倍くらいまでで、それより長いと条件を下げるので、そこがあると新人が迷わない」)。「確認が必要」「明確にするとよい」だけで終わる感想は書かない。専門知識から引いた所には「ふつうは〜」と添える(1つの感想に1回まで)。知識の番号(R1 など)や「専門知識」「参考資料」という言葉は書かない。写真は、文書の中で何のために貼ってあるか(作業の対象そのもの、やり方の見本、書き込みの手本、完成の見本など)を同じページの文字から考え、文書の目的に照らして意味のある所を感想にする。段の文と写真が対応しているか、どこを見ればよいか分かるかも見る。文書を読めば分かることは聞かない。言えることが無い分類は少なくてよい。各0〜4個。写真は先頭3枚だけを読んでいて、ページの下地の画像は読めていないので、読めていない所が足りないとは言わない。',
  'questions: 素朴な質問(読んで分からなかったこと、聞いてみたいこと)',
  'missing: ここが足りないかも',
  'unclear: ここが分かりにくいかも',
  'ideas: こうしたらいいかも',
  '次の JSON だけを返す。{"questions":[...],"missing":[...],"unclear":[...],"ideas":[...]}',
].join('\n');

const hashPrompt = (knowledge: string) => createHash('sha256')
  .update([SYSTEM_PROMPT, PHOTO_PROMPT, FEEDBACK_PROMPT, knowledge].join('\n'))
  .digest('hex')
  .slice(0, 12);

export const PROMPT_VERSION = hashPrompt(PROCEDURE_DOCUMENT_FEEDBACK_REFERENCE);

export function feedbackKnowledge(additions: readonly string[]) {
  return [PROCEDURE_DOCUMENT_FEEDBACK_REFERENCE, ...additions].join('\n');
}

export function feedbackPromptVersion(additions: readonly string[]) {
  return additions.length ? hashPrompt(feedbackKnowledge(additions)) : PROMPT_VERSION;
}

export function buildProcedureDocumentFeedbackPrompt(modelInput: string, additions: readonly string[] = []) {
  const split = modelInput.indexOf('\n\n=== 文書の文字');
  if (split < 0) return null;
  const knowledge = feedbackKnowledge(additions);
  const messages: TextChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: `${modelInput.slice(0, split)}\n\n=== 専門知識(機械加工・段取り・組立・検査と、手順書の作り方)\n${knowledge}${modelInput.slice(split)}\n\n${FEEDBACK_PROMPT}` },
  ];
  return { messages, promptVersion: feedbackPromptVersion(additions) };
}

export function createNameRedactor(employees: Pick<Employee, 'displayName' | 'lastName' | 'firstName'>[]) {
  const aliases = new Map<string, number>();
  employees.forEach(({ displayName, lastName, firstName }, index) => {
    const last = lastName?.trim();
    const first = firstName?.trim();
    const fullNames = last && first ? [last + first, `${last} ${first}`, `${last}\u3000${first}`] : [];
    for (const name of [displayName.trim(), last, first, ...fullNames]) {
      if (name && Array.from(name).length >= 2 && !aliases.has(name)) aliases.set(name, index);
    }
  });
  if (!aliases.size) return (text: string) => text;
  const pattern = new RegExp([...aliases.keys()]
    .sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'), 'gu');
  const labels = new Map<number, string>();
  return (text: string) => text.replace(pattern, name => {
    const employee = aliases.get(name)!;
    const previous = labels.get(employee);
    if (previous) return previous;
    let label = '';
    for (let n = labels.size + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      label = String.fromCharCode(65 + (n - 1) % 26) + label;
    }
    const replacement = `作業者${label}`;
    labels.set(employee, replacement);
    return replacement;
  });
}

export function parseFeedback(raw: string, redact: (text: string) => string, allowEmpty = false) {
  const data = extractJsonObject(raw);
  if (!data) return null;
  const strings = (value: unknown) => stringList(value, 6).map(redact);
  const sections = {
    questions: strings(data.questions),
    missing: strings(data.missing),
    unclear: strings(data.unclear),
    ideas: strings(data.ideas),
  };
  const validEmpty = allowEmpty && Object.keys(sections).every(key => Array.isArray(data[key]) && data[key].length === 0);
  return validEmpty || Object.values(sections).some(items => items.length) ? sections : null;
}
