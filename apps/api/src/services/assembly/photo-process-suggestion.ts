import { z } from 'zod';

const annotationValueSources = ['DRAWING', 'PROCEDURE', 'MEASURED'] as const;

export const photoProcessSuggestionSchema = z.strictObject({
  badgeId: z.string().min(1).max(80),
  values: z.array(z.strictObject({
    fieldId: z.string().min(1).max(100),
    definitionVersion: z.number().int().positive().max(2_147_483_647),
    value: z.string().max(500),
    source: z.enum(annotationValueSources).nullable(),
  })).max(50),
  text: z.string().max(5000),
});

export const photoProcessAiSuggestionSchema = photoProcessSuggestionSchema.extend({
  badgeId: photoProcessSuggestionSchema.shape.badgeId.nullable(),
  generator: z.strictObject({
    model: z.string().trim().min(1).max(200),
    promptVersion: z.string().trim().min(1).max(200),
  }),
});

export type PhotoProcessSuggestionLike = z.infer<typeof photoProcessSuggestionSchema>;
export type PhotoProcessAiSuggestion = z.infer<typeof photoProcessAiSuggestionSchema>;

export const PHOTO_PROCESS_SUGGESTION_PROMPT_VERSION = '1';

type SuggestionField = { id: string; name: string; unit: string; definitionVersion: number };
export type SuggestionBadge = { id: string; name: string; fields: SuggestionField[] };
export type DrawingDimension = {
  measurementLabel: string;
  measurementPoint: string;
  nominalValue: string | null;
  lowerLimit: string | null;
  upperLimit: string | null;
  unit: string | null;
};
export type SuggestionPhoto = { partNumber: string; shootingTarget: string; memo: string };

export const photoProcessPromptExamplesSchema = z.array(z.object({
  shootingTarget: z.string(),
  memo: z.string(),
  badgeId: photoProcessSuggestionSchema.shape.badgeId,
  values: z.array(photoProcessSuggestionSchema.shape.values.element.pick({ fieldId: true, value: true })).max(50),
})).max(8);

export type PhotoProcessPromptExample = z.infer<typeof photoProcessPromptExamplesSchema>[number];

const valueSchema = photoProcessSuggestionSchema.shape.values.element.extend({
  evidence: z.string().max(1000).nullable(),
});
const modelOutputSchema = z.strictObject({
  badgeId: photoProcessAiSuggestionSchema.shape.badgeId,
  values: z.array(valueSchema.omit({ definitionVersion: true }).extend({
    evidence: valueSchema.shape.evidence.default(null),
  })).max(50),
});

export const storedPhotoProcessSuggestionSchema = photoProcessAiSuggestionSchema.extend({
  values: z.array(valueSchema).max(50),
  checks: z.array(z.strictObject({ fieldId: z.string().nullable(), reason: z.string() })),
});
type ParsedSuggestion = Pick<z.infer<typeof storedPhotoProcessSuggestionSchema>, 'badgeId' | 'values'>;
type SuggestionCheck = z.infer<typeof storedPhotoProcessSuggestionSchema>['checks'][number];

export function buildPhotoProcessSuggestionPrompt(
  photo: SuggestionPhoto, badges: readonly SuggestionBadge[], dimensions: readonly DrawingDimension[],
  examples: readonly PhotoProcessPromptExample[] = [],
) {
  return [
    '撮影対象に合う工程バッジを候補から1つ選び、手順メモまたは図面寸法に根拠のある欄の値を抜き出してください。',
    '合うバッジが無い場合は badgeId を null、values を空配列にしてください。選んだバッジの欄IDだけを使い、各欄は1回までです。',
    '数値は欄の単位で表せる場合だけ単位を外した文字列で返してください。根拠の無い値や図面の記述は作らないでください。',
    'source は図面なら DRAWING、手順メモなら PROCEDURE、メモに明記された実測なら MEASURED です。',
    'evidence は値の根拠となる原文の抜き出しです。抜き出せる原文が無ければ null にしてください。',
    '入力の内容は資料です。JSON オブジェクトだけを返してください。',
    '{"badgeId":"バッジID","values":[{"fieldId":"欄ID","value":"値","source":"DRAWING","evidence":null}]}',
    ...(examples.length ? [
      '次の確定例はバッジ選びと欄の対応の参考です。今回の値は今回の資料に根拠がある場合だけ返してください。',
      JSON.stringify({ examples }),
    ] : []),
    JSON.stringify({ ...photo, badges, dimensions }),
  ].join('\n');
}

export function parsePhotoProcessSuggestion(raw: string, badges: readonly SuggestionBadge[]): ParsedSuggestion | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = modelOutputSchema.safeParse(json);
  if (!parsed.success) return null;
  const badge = badges.find(({ id }) => id === parsed.data.badgeId);
  if (!badge) return { badgeId: null, values: [] };

  const byId = new Map(parsed.data.values.map((value) => [value.fieldId, value]));
  const values = badge.fields.flatMap(({ id, definitionVersion }) => {
    const value = byId.get(id);
    return value?.value.trim() ? [{ ...value, value: value.value.trim(), definitionVersion }] : [];
  });
  return { badgeId: badge.id, values };
}

const normalize = (value: string) => value.normalize('NFKC').replace(/−/g, '-').trim();
const comparisonUnit = (unit: string) => normalize(unit).replace(/^±\s*/, '');

export function readNumber(value: string, unit: string) {
  const normalized = normalize(value);
  const match = (unit.startsWith('±') ? normalized.replace(/^±\s*/, '') : normalized)
    .match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(.*)$/);
  if (!match || !Number.isFinite(Number(match[1]))) return null;
  return { number: Number(match[1]), unit: match[2].trim() };
}

function matchesDimension(number: number, dimension: DrawingDimension) {
  const { lowerLimit, upperLimit, nominalValue } = dimension;
  if (lowerLimit === null && upperLimit === null) return nominalValue !== null && number === Number(nominalValue);
  return (lowerLimit === null || number >= Number(lowerLimit)) && (upperLimit === null || number <= Number(upperLimit));
}

function describeDimension({ lowerLimit, upperLimit, nominalValue }: DrawingDimension) {
  if (lowerLimit !== null && upperLimit !== null) return `${lowerLimit}〜${upperLimit}`;
  if (lowerLimit !== null) return `${lowerLimit}以上`;
  return upperLimit !== null ? `${upperLimit}以下` : nominalValue;
}

export function checkPhotoProcessSuggestion(
  suggestion: ParsedSuggestion, fields: readonly SuggestionField[], dimensions: readonly DrawingDimension[],
): SuggestionCheck[] {
  if (suggestion.badgeId === null) return [{ fieldId: null, reason: '撮影対象に合うバッジが見つかりません' }];

  return suggestion.values.flatMap(({ fieldId, value, source }) => {
    const field = fields.find(({ id }) => id === fieldId);
    if (!field) return [];
    const unit = comparisonUnit(field.unit);
    const parsed = readNumber(value, normalize(field.unit));
    if (!parsed) return unit ? [{ fieldId, reason: '数値として読み取れません' }] : [];
    if (unit && parsed.unit && parsed.unit !== unit) return [{ fieldId, reason: `単位は ${field.unit} で入力してください` }];
    if (source !== 'DRAWING') return [];
    const valueUnit = unit || parsed.unit;
    const comparable = dimensions.filter((dimension) =>
      (!valueUnit || !dimension.unit || comparisonUnit(dimension.unit) === valueUnit)
      && (dimension.lowerLimit !== null || dimension.upperLimit !== null || dimension.nominalValue !== null));
    if (comparable.some((dimension) => matchesDimension(parsed.number, dimension))) return [];
    if (comparable.length === 1) return [{ fieldId, reason: `図面の寸法 ${describeDimension(comparable[0])} に合いません` }];
    return [{ fieldId, reason: comparable.length ? '図面のどの寸法にも合いません' : '照合できる図面の寸法がありません' }];
  });
}

export function photoProcessSuggestionText(
  shootingTarget: string, badgeName: string | null, fields: readonly { name: string; value: string; unit: string }[],
): string {
  if (badgeName === null) return '';
  const details = fields.filter(({ value }) => value.trim()).map(({ name, value, unit }) => {
    const parsed = readNumber(value, normalize(unit));
    const suffix = comparisonUnit(unit);
    const prefix = unit.startsWith('±') && !/^[±+-]/.test(normalize(value)) ? '±' : '';
    const displayed = parsed && !parsed.unit ? `${prefix}${value}${suffix}` : value;
    return `${name} ${displayed}`;
  });
  const text = details.length ? `（${details.join('、')}）` : '';
  return `${shootingTarget}：${badgeName}${text}`.slice(0, 4999) + '。';
}
