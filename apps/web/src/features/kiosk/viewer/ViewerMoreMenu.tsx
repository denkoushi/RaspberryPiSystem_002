import { Dialog } from '../../../components/ui/Dialog';
import { haizenTabletColors } from '../../mobile-placement/ui/haizenPhoneTokens';

import { viewerMoreTiles, type ViewerMenuTab } from './viewerTiles';
import './viewerMoreMenu.css';

export type { ViewerMenuTab, ViewerMoreTab } from './viewerTiles';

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
