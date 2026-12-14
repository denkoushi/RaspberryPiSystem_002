import { catalogEntries } from './catalog.mjs';
import { nextIsoDay, parsePeriods, previousIsoDay } from './period-parse.mjs';
import { applyDepartment, DEFAULT_RESULT_LIMIT, QUERY_PLAN_SCHEMA, validateQueryPlan } from './query-plan.mjs';
import { isParticleFragment, stripListedTerms, structuralWords } from './structural-text.mjs';
import { findCandidateValues, hierarchyGroups, normalizeForMatch } from './value-index.mjs';

function dateFilter(source, field, { from, to }) {
  if (from && to) return { source, field, op: 'between', values: [from, to] };
  return from ? { source, field, op: 'after', values: [previousIsoDay(from)] }
    : { source, field, op: 'before', values: [nextIsoDay(to)] };
}

// A partial value is not a selection. Only an indexed organization prefix has a
// defined meaning as a group, and a longer exact name takes precedence over it.
function indexedTerms(text, entry, index) {
  const terms = findCandidateValues(text, index, entry)
    .filter(hit => hit.values.length === 1 && normalizeForMatch(hit.values[0]) === hit.term);
  for (const field of entry.fields) {
    if (field.role !== 'organization' || !field.filterable || !field.enumerated) continue;
    for (const group of hierarchyGroups(index.values[entry.id]?.[field.key])) {
      const term = normalizeForMatch(group.prefix);
      if (!text.includes(term)) continue;
      const exact = terms.find(hit => hit.field === field.key && hit.term === term);
      if (exact) exact.values = group.values;
      else terms.push({ term, field: field.key, values: group.values });
    }
  }
  return terms.filter(hit => !terms.some(other => other.field === hit.field
    && other.term.length > hit.term.length && other.term.includes(hit.term)));
}

export function namedSources(question, catalog) {
  const text = normalizeForMatch(String(question).normalize('NFKC'));
  return catalogEntries(catalog).filter(entry => text.includes(normalizeForMatch(entry.label)));
}

// Consume only the catalog, explicit search text, applied conditions and the
// retrieval grammar. In particular, leftover text is never made a search term.
// sourceHint names the source only when the question itself names none.
export function fastPlan(question, catalog, valueIndex, now, sourceHint, department) {
  let text = String(question).normalize('NFKC').trim();
  const quoted = text.match(/「[^「」]+」/gu) ?? [];
  if (quoted.length > 1) return null;
  const semanticQuery = quoted.length ? quoted[0].slice(1, -1).trim() : '';
  if (quoted.length) {
    if (!semanticQuery || semanticQuery.length > 200) return null;
    text = text.replace(quoted[0], ' ');
  }
  text = normalizeForMatch(text);
  if (department) {
    const term = normalizeForMatch(department.term);
    if (!term || !text.includes(term)) return null;
    text = text.replace(term, ' ');
  }
  const named = namedSources(text, catalog);
  const sources = named.length ? named
    : catalogEntries(catalog).filter(entry => sourceHint ? entry.id === sourceHint
      : department && entry.fields.some(field => field.key === 'originDepartmentName'));
  if (sources.length !== 1) return null;
  const entry = sources[0];
  const source = entry.id;
  const dates = entry.fields.filter(field => field.role === 'date' && field.filterable);
  const date = dates.length === 1 ? dates[0] : null;
  const filters = [];
  const periods = parsePeriods(text, now);
  if (periods.length) {
    if (!date || periods.length !== 1 || periods[0].interpretations.length !== 1) return null;
    const bounds = periods[0].interpretations[0];
    for (const day of [bounds.from, bounds.to]) {
      if (day && (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)) return null;
    }
    if (bounds.from && bounds.to && bounds.from > bounds.to) return null;
    filters.push(dateFilter(source, date.key, bounds));
    text = text.replace(periods[0].text, ' ');
  }
  const counts = [...text.matchAll(/(\d+)\s*件/gu)];
  if (counts.length > 1) return null;
  const limit = counts.length ? Number(counts[0][1]) : DEFAULT_RESULT_LIMIT;
  if (counts.length) text = text.replace(counts[0][0], ' ');

  const terms = indexedTerms(text, entry, valueIndex);
  for (const { field, values, term } of terms) {
    if ((department && field === 'originDepartmentName') || !text.includes(term) || filters.some(filter => filter.field === field)) return null;
    const label = normalizeForMatch(entry.fields.find(item => item.key === field).label);
    const start = text.indexOf(term);
    const before = text.slice(0, start).trimEnd();
    const prefix = before.endsWith(label) ? before.slice(0, -label.length) : before;
    text = prefix + ' ' + text.slice(start + term.length);
    filters.push({ source, field, op: values.length === 1 ? 'eq' : 'in', values });
  }
  if (!department && !filters.length && !semanticQuery && !(date && counts.length)) return null;
  const rest = stripListedTerms(text, semanticQuery ? [entry.label] : [entry.label, ...structuralWords]);
  if (!rest.split(/[\s、。,.!?]+/u).every(isParticleFragment)) return null;
  const checked = validateQueryPlan(applyDepartment({
    schema: QUERY_PLAN_SCHEMA, sources: [source], filters, semanticQuery, limit,
    display: entry.fields.map(field => field.key), unresolved: [],
    sort: date && !semanticQuery ? { field: date.key, direction: 'desc' } : 'relevance',
    diagnostics: { limitExplicit: counts.length > 0, ...(semanticQuery ? { contentSpan: semanticQuery } : {}) },
  }, department), catalog, valueIndex);
  return checked.ok ? checked.plan : null;
}
