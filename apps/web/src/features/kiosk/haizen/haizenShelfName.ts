export const haizenShelfName = (shelf: { displayLabel?: string | null; shelfCodeRaw: string }) => shelf.displayLabel || shelf.shelfCodeRaw;
