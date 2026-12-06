import { Dialog } from '../../../components/ui/Dialog';
import { haizenMenuTiles } from '../../mobile-placement/haizen/haizenMenuTiles';
import { haizenTabletColors } from '../../mobile-placement/ui/haizenPhoneTokens';

import './viewerMoreMenu.css';

const viewerMoreTiles = [
  { id: 'purchase', label: '購買', hint: null, color: 'slip' },
  { id: 'parts', label: '部品', hint: null, color: 'slip' },
  ...haizenMenuTiles.filter(tile => tile.id !== 'stocktake'),
] as const;

export type ViewerMoreTab = typeof viewerMoreTiles[number]['id'];

export default function ViewerMoreMenu({ onClose, onSelect }: { onClose: () => void; onSelect: (tab: ViewerMoreTab) => void }) {
  return <Dialog isOpen onClose={onClose} title="ほかの画面"
    overlayClassName="viewer-more-overlay" className="viewer-more-panel">
    <div className="viewer-more-tiles">
      {viewerMoreTiles.map(tile => <button key={tile.id} type="button" aria-label={tile.label} onClick={() => onSelect(tile.id)}>
        <span aria-hidden className="viewer-more-mark" style={{ borderColor: haizenTabletColors[tile.color] }} />
        <span>{tile.label}{tile.hint && <small>{tile.hint}</small>}</span>
      </button>)}
    </div>
  </Dialog>;
}
