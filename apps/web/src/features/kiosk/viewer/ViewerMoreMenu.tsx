import { Dialog } from '../../../components/ui/Dialog';
import { haizenMenuTiles } from '../../mobile-placement/haizen/haizenMenuTiles';
import { haizenTabletColors } from '../../mobile-placement/ui/haizenPhoneTokens';

import './viewerMoreMenu.css';

const viewerMoreTiles = [
  { id: 'purchase', label: '購買', hint: null, color: 'slip' },
  { id: 'parts', label: '部品', hint: null, color: 'slip' },
  { id: 'inspectionDrawing', label: '検査図面', hint: null, color: 'slip' },
  { id: 'selfInspection', label: '自主検査', hint: null, color: 'slip' },
  ...haizenMenuTiles.filter(tile => tile.id !== 'stocktake'),
  { id: 'signage', label: 'サイネージ', hint: null, color: 'signage' },
] as const;

export type ViewerMenuTab = typeof viewerMoreTiles[number]['id'];
export type ViewerMoreTab = Exclude<ViewerMenuTab, 'inspectionDrawing' | 'selfInspection' | 'signage' | 'setupPhotos'>;

export default function ViewerMoreMenu({ onClose, onSelect }: { onClose: () => void; onSelect: (tab: ViewerMenuTab) => void }) {
  return <Dialog isOpen onClose={onClose} title="ほかの画面"
    overlayClassName="viewer-more-overlay" className="viewer-more-panel">
    <div className="viewer-more-tiles">
      {viewerMoreTiles.map(tile => <button key={tile.id} type="button" aria-label={tile.label} onClick={() => onSelect(tile.id)}>
        <span aria-hidden className="viewer-more-mark" style={{ borderColor: tile.color === 'signage' ? '#ff6a2b' : haizenTabletColors[tile.color] }} />
        <span>{tile.label}{tile.hint && <small>{tile.hint}</small>}</span>
      </button>)}
    </div>
  </Dialog>;
}
