import { useEffect, useState } from 'react';

import { getApiErrorMessage } from '../../../api/errors';
import { buildContentLibrary } from '../../admin/signage-hub/hubModel';
import { getSignageSwitchOptions, replaceSignage, verifySignageSwitchPin } from '../../admin/signage-hub/signageSwitchApi';
import { SignageSwitchForm } from '../../admin/signage-hub/SignageSwitchForm';
import { invButton } from '../inventory/inventoryUi';
import { KioskOperationPinPad } from '../inventory/setup/InventoryPinPad';

type Options = Awaited<ReturnType<typeof getSignageSwitchOptions>>;

export default function ViewerSignageSwitch({ onBack }: { onBack: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    let active = true;
    void getSignageSwitchOptions(token).then((loaded) => {
      if (active) setOptions(loaded);
    }).catch((err: unknown) => {
      if (active) setError(getApiErrorMessage(err, '読み込めませんでした'));
    });
    return () => { active = false; };
  }, [token]);

  if (!token) return <KioskOperationPinPad variant="signage" onUnlocked={setToken} onCancel={onBack} verifyPassword={verifySignageSwitchPin} />;

  return <>
    {options ? <SignageSwitchForm
      items={buildContentLibrary(options)}
      schedules={options.schedules}
      clients={options.clients}
      emergencyActive={options.emergencyActive}
      token={token}
      onBack={onBack}
      ready={!error}
      onReplace={async (input) => {
        await replaceSignage(input, token);
        try {
          setOptions(await getSignageSwitchOptions(token));
        } catch (err) {
          setError(getApiErrorMessage(err, '予定を読み込めませんでした'));
        }
      }}
    /> : <div className="flex items-center gap-3 p-4">
      <button type="button" className={invButton} onClick={onBack}>‹ 戻る</button>
      <h1 className="text-[22px] font-black">サイネージ</h1>
      {!error && <p role="status">読込中…</p>}
    </div>}
    {error && <p role="alert" className="p-4 text-inv-red">{error}</p>}
  </>;
}
