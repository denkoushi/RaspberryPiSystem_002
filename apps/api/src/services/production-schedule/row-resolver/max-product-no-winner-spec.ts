import { PRODUCTION_SCHEDULE_LOGICAL_KEY_COLUMNS } from './constants.js';

const SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** @internal */
export const quoteSqlIdentifierOrThrow = (identifier: string): string => {
  if (!SQL_IDENTIFIER_PATTERN.test(identifier)) {
    throw new Error(`Invalid SQL identifier: ${identifier}`);
  }
  return `"${identifier}"`;
};

/**
 * 一覧と保存の照合で「数える行」の条件。振り直しで古くなった印(supersededAt)の付いた行は数えない。
 * 表示用の winner 集合、保存用の照合(grinding-planning-board/source.ts)、行ごとの winner 条件がすべてこれを使う。
 * どこか1か所だけ変えると、表示と保存で列の版が食い違い、正しい保存が断られる(#3361)。
 */
export const buildMaxProductNoCountedRowCondition = (rowAlias: string): string =>
  `${quoteSqlIdentifierOrThrow(rowAlias)}."supersededAt" IS NULL`;

/**
 * 「同一行キー」(4列 + ProductNo)を `COALESCE(rowData->>'col','')` 列の並びとして表現（ PARTITION / 結合キー共通）。
 *
 * NOTE: `buildMaxProductNoLogicalKeyMatchAndSql`(`buildMaxProductNoWinnerCondition` の同一キー判定)と完全一致させることが契約。
 */
export const buildMaxProductNoLogicalKeyPartitionExprs = (rowAlias: string): string => {
  const rowAliasQuoted = quoteSqlIdentifierOrThrow(rowAlias);
  const columns = PRODUCTION_SCHEDULE_LOGICAL_KEY_COLUMNS.map(
    (column) => `COALESCE(${rowAliasQuoted}."rowData"->>'${column}', '')`
  ).join(', ');
  return `${columns}, BTRIM(COALESCE(${rowAliasQuoted}."rowData"->>'ProductNo', ''))`;
};

const buildMaxProductNoWinnerSelectionKeyExprs = (rowAlias: string): string[] => {
  const rowAliasQuoted = quoteSqlIdentifierOrThrow(rowAlias);
  return [
    `CASE
      WHEN (${rowAliasQuoted}."rowData"->>'ProductNo') ~ '^[0-9]+$' THEN ((${rowAliasQuoted}."rowData"->>'ProductNo'))::bigint
      ELSE -1
    END`,
    `${rowAliasQuoted}."createdAt"`,
    `${rowAliasQuoted}."id"`,
  ];
};

/**
 * winner 行の ORDER BY（ProductNo 数値降順 → createdAt 降順 → id 降順）。
 * `buildMaxProductNoWinnerCondition` の「より優先される行」の比較と同じ並びを使う。
 */
export const buildMaxProductNoWinnerSelectionOrderBySql = (rowAlias: string): string =>
  buildMaxProductNoWinnerSelectionKeyExprs(rowAlias)
    .map((expr) => `${expr} DESC`)
    .join(',\n    ');

/**
 * `preferredAlias` の行が `otherAlias` の行より winner 順で前に来る(すべて降順なので行の比較で「大きい」)条件。
 * 並べ替えの式は `buildMaxProductNoWinnerSelectionOrderBySql` と共通。
 */
export const buildMaxProductNoWinnerPrecedesSql = (preferredAlias: string, otherAlias: string): string =>
  `(${buildMaxProductNoWinnerSelectionKeyExprs(preferredAlias).join(', ')}) > (${buildMaxProductNoWinnerSelectionKeyExprs(otherAlias).join(', ')})`;

/**
 * 行ごとの winner 条件で、内側行と外側行の論理キー一致を組み立てる。
 */
export const buildMaxProductNoLogicalKeyMatchAndSql = (
  innerAlias: string,
  outerAlias: string
): string => {
  const inner = quoteSqlIdentifierOrThrow(innerAlias);
  const outer = quoteSqlIdentifierOrThrow(outerAlias);
  const conditions = PRODUCTION_SCHEDULE_LOGICAL_KEY_COLUMNS.map(
    (column) =>
      `COALESCE(${inner}."rowData"->>'${column}', '') = COALESCE(${outer}."rowData"->>'${column}', '')`
  ).join('\n      AND ');
  return `${conditions}\n      AND BTRIM(COALESCE(${inner}."rowData"->>'ProductNo', '')) = BTRIM(COALESCE(${outer}."rowData"->>'ProductNo', ''))`;
};
