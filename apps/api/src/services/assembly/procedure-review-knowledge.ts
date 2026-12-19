import { PROCEDURE_DOCUMENT_FEEDBACK_REFERENCE } from './procedure-document-feedback.reference.js';
import { PROCEDURE_REVIEW_KNOWLEDGE } from './procedure-review-knowledge.data.js';

function splitReferences(source: string) {
  const references = new Map<string, string>();
  for (const section of source.split(/(?=^\[R\d+ )/m)) {
    const id = section.match(/^\[(R\d+) /)?.[1];
    if (id) references.set(id, section.trimEnd());
  }
  return references;
}

const references = splitReferences(PROCEDURE_DOCUMENT_FEEDBACK_REFERENCE);

export function selectReviewKnowledge(input: { headings: string[] | string; text: string }, budgetChars = 7000) {
  const headings = (Array.isArray(input.headings) ? input.headings.join('\n') : input.headings).normalize('NFKC');
  const body = input.text.normalize('NFKC');
  const required = PROCEDURE_REVIEW_KNOWLEDGE.find(section => section.id === 'K17')!;
  const selected = new Map([[required.id, required.text], ['R12', references.get('R12')!]]);
  let remaining = budgetChars - required.text.length - selected.get('R12')!.length - 2;

  if (remaining < 0) return { sectionIds: [...selected.keys()], text: [...selected.values()].join('\n\n') };

  function append(id: string, text: string) {
    if (selected.has(id) || text.length + 2 > remaining) return;
    selected.set(id, text);
    remaining -= text.length + 2;
  }

  const ranked = PROCEDURE_REVIEW_KNOWLEDGE.map(({ id, keys, text }) => {
    let score = 0;
    let bodyHits = 0;
    for (const key of new Set(keys.map(key => key.normalize('NFKC')))) {
      if (body.includes(key)) {
        score += 3;
        bodyHits++;
      } else if (headings.includes(key)) score++;
    }
    return { id, text, score, bodyHits };
  }).filter(section => section.score >= 3)
    .sort((a, b) => b.score - a.score || b.bodyHits - a.bodyHits || a.id.localeCompare(b.id));

  for (const { id, text } of ranked) append(id, text);
  for (const [id, text] of selected) {
    if (!id.startsWith('K')) continue;
    for (const [list] of text.matchAll(/R\d+(?:\s*・\s*R\d+)*\s*参照/g)) {
      for (const [ref] of list.matchAll(/R\d+/g)) {
        const section = references.get(ref);
        if (section) append(ref, section);
      }
    }
  }
  return { sectionIds: [...selected.keys()], text: [...selected.values()].join('\n\n') };
}
