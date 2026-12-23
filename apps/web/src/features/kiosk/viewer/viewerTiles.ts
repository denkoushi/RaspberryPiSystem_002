// main.tsx の最初の読み込みから使うため、部品や CSS を import しない。
import { haizenMenuTiles } from '../../mobile-placement/haizen/haizenMenuTiles';

export const viewerWorkTabs = [['verify', '照合'], ['place', '配膳']] as const;

export const viewerMoreTiles = [
  { id: 'purchase', label: '購買', hint: null, color: 'slip' },
  { id: 'parts', label: '部品', hint: null, color: 'slip' },
  { id: 'inspectionDrawing', label: '検査図面', hint: null, color: 'slip' },
  { id: 'selfInspection', label: '自主検査', hint: null, color: 'slip' },
  ...haizenMenuTiles.filter(tile => tile.id !== 'stocktake'),
  { id: 'signage', label: 'サイネージ', hint: null, color: 'signage' },
] as const;

export type ViewerMenuTab = typeof viewerMoreTiles[number]['id'];
export type ViewerMoreTab = Exclude<ViewerMenuTab, 'inspectionDrawing' | 'selfInspection' | 'signage' | 'setupPhotos'>;
