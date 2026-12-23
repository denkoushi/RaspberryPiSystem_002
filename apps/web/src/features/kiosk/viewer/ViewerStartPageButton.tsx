import { StartPageButton } from '../../../components/kiosk/StartPageButton';

import { DEFAULT_VIEWER_START_PAGE, saveViewerStartPage, useSavedViewerStartPage, VIEWER_START_PAGE_LABELS, type ViewerStartPage } from './viewerStartPage';

type Props = { page: ViewerStartPage; noticeBottom: number; className?: string };

export function ViewerStartPageButton({ page, noticeBottom, className = 'h-12 w-12' }: Props) {
  const saved = useSavedViewerStartPage();
  return <StartPageButton current={page} isInitial={(saved ?? DEFAULT_VIEWER_START_PAGE) === page} saved={saved} className={className} noticeBottom={noticeBottom}
    save={async value => {
      saveViewerStartPage(value);
      return VIEWER_START_PAGE_LABELS[value ?? DEFAULT_VIEWER_START_PAGE];
    }} />;
}
