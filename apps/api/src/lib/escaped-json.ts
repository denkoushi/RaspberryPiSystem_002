/** 区切りのタグや script 要素の中に入れても、タグとして読まれない JSON。 */
export function escapedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}
