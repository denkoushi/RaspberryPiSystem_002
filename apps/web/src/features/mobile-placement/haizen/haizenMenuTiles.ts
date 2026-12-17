export const haizenMenuTiles = [
  { id: 'schedule', label: '日程', hint: 'エクセルの製番', path: '/kiosk/mobile-placement/schedule-seibans', icon: 'calendar', color: 'teal' },
  { id: 'pallet', label: 'パレット', hint: '加工機ごとの部品', path: '/kiosk/mobile-placement/pallet-viz', icon: 'pallet', color: 'teal' },
  { id: 'zero2w', label: 'Zero2W 配膳', hint: '棚スキャナの記録', path: '/kiosk/mobile-placement/zero2w-status', icon: 'zero', color: 'slip' },
  { id: 'shelfMaster', label: '棚マスタ', hint: '写真で棚を登録する', path: '/kiosk/mobile-placement/shelf-master', icon: 'grid', color: 'actual' },
  { id: 'stocktake', label: '棚卸', hint: null, path: '/kiosk/mobile-placement/stocktake', icon: 'receipt', color: 'shelf' },
  { id: 'setupPhotos', label: '段取写真', hint: null, path: '/kiosk/mobile-placement/setup-photos', icon: 'photo', color: 'slip' }
] as const;
