---
title: "指で入力の再現試験と短いつまみの確認"
tags: [キオスク, 指ポインタ, 手検出, 再生]
audience: [開発者]
last-verified: 2026-12-31
related: ["../knowledge-base/KB-470-finger-pointer-smooth-motion.md"]
---

# 指で入力の再現試験と短いつまみの確認

## Purpose / Big Picture

同じ入力を繰り返し流して、指で狙った位置と押下のずれを切り分ける。仙台01の手検出を使う場合だけを対象とする。ブラウザでの検出と、手の入力を使わない画面は変えない。[KB-470](../knowledge-base/KB-470-finger-pointer-smooth-motion.md) の細かい移動、止まりにくさ、ボタンへの寄り方を保つ。

## Progress

- [x] 2026-12-31 仙台01の既存記録と、作った手を使う再生試験を追加した。調整用の自由操作と最後に見る別撮りの移動を分けた。
- [ ] 別の変更として、短いつまみの取りこぼしを減らせるか試す。
- [ ] 正解を決めて撮った操作で誤押下、狙い、ドラッグを確認する。端末での描画時間と体感、統合と反映は未確認。

## Context and Orientation

手検出は Pi4 上の hand-agent が画像から手の関節など21点を求める処理。Web は、画像上の点と奥行きも含む点を使って指の開閉を判定する。押下は指を閉じたときの pointerdown、クリックはボタン上でドラッグせず離したときの click。空白でもドラッグ開始用に押下が出る。個々のイベントが操作の正解かどうかは記録だけでは分からない。

## Concrete Steps

リポジトリ直下で依存を導入済みの Mac から実行する。通常は次の1行で、44pxのボタン上の揺れ、通常と短いつまみ、通過、開いた手、奥行きだけ離れた手、欠落を含むドラッグ、長い見失いを33・53・67ms間隔で試せる。到着時刻にもばらつきを加える。

    HEAVY_RUN_PC=0 pnpm --dir apps/web exec vitest run fingerReplay.test.tsx --silent=false --reporter=verbose

実機記録と画像検出も一度に試すには、同じ命令の前に次の環境変数を付ける。記録やモデルは作業フォルダの外に置く。Python は clients/hand-agent と同じ LiteRT 2.5.0、OpenCV、NumPy がある環境で python3 を使う。モデルは [配備と同じ2ファイル](../../infrastructure/docker/Dockerfile.hand-agent) を使う。[Google のモデルカード](https://drive.google.com/file/d/1-rmIgTfuCbBPW_IFHkh3f0-U_lnGrWpg/view) は Lite と Full を Apache 2.0 としている。新しいデータセットやモデルは不要。

    FINGER_RECORD=/private/path/run.jsonl FINGER_RECTS=/private/path/rects.json FINGER_VERIFY=1 FINGER_DETECT=1 HAND_AGENT_MODEL_DIR=/private/path/models HEAVY_RUN_PC=0 pnpm --dir apps/web exec vitest run fingerReplay.test.tsx --silent=false --reporter=verbose

記録だけなら FINGER_DETECT と HAND_AGENT_MODEL_DIR を外す。FINGER_VERIFY は変更前の照合専用。押下のない記録と判定変更後の比較では外す。FINGER_RECTS を外すとボタンのない面で測る。

## Interfaces and Dependencies

[fingerReplay.test.tsx](../../apps/web/src/features/kiosk/finger-pointer/fingerReplay.test.tsx) は既存の stage5 形式を読む。JSONL の各行は h、c と任意の e。時刻は同じページの開始からの ms で昇順とする。h は [受信時刻, 撮影時刻, 推論ms, 処理ms, 画像上の21点, 立体の21点] の配列。各点は [x,y,z]、見失いは空配列。c は [描画時刻,x,y,…] の配列。e は [時刻,種類,x,y,タグ名] の配列。別ファイルのボタン配置は [左,上,幅,高さ] の配列。画面は1920×1080、入力は320×240に限定している。

テスト内の WebSocket から本番の受信、判定、ボタン探し、押下、表示を通す。記録の描画時刻でカーソル位置を比較し、作った動きは16msごとに描く。端末の処理時間や実際の重なり順は再現できない。[画像試験](../../scripts/perf/finger-detection.py) は自作の開いた手に移動、横幅の短縮、減光、遮蔽を加え、本番の Tracker に通す。撮影と転送の遅れは加えず、推論時間は実行した機械の値。記録済みの21点から画像の検出精度は測れない。

## Surprises & Discoveries

自由操作は3,920コマ中975コマで手が見えた。前後に手があり受信間隔が1秒未満の欠落は5区間9コマ。手ありの連続コマで撮影間隔の50%点68ms、90%点102ms。撮影から受信までの50%点115ms。過去の集計と比較できるよう、各分位点は昇順の0始まりで「件数×割合」の小数部を切り捨てた位置の実測値を使う。偶数件の50%点は中央2件の大きい方を採る。近接6区間で押下5回、うち空白2回。残る1区間は2コマ64msの近接後、画像上は近いまま立体の距離だけが開始条件を外れた。枠は前後18描画とも出ていた。

## Validation and Acceptance

自由操作の入力と押下5回が合い、時刻差は最大14.7ms。撮影開始前のクリックは除いた。照合は押下数と順番ごとの時刻差20ms以内だけに限定。これは過去の記録との再現誤差であり、許容入力遅延ではない。旧版で記録されたクリックは3回、現行版と別時点の静的配置で4回。実際に押したボタンの位置にボタンがない例もある。対応した2,753描画の位置誤差90%点は41.62px。クリック数や表示の差を改善の証拠に使わない。

作った手は通常、傾き、暗さ各36/36コマ、隠れ31/36コマ検出、誤押下0。比較条件を Lite モデル・2スレッドに固定する。合格には各条件とも押下0回、遮蔽した5コマを除いて21点の検出漏れが1コマ以内（通常・傾き・暗さ各35/36以上、隠れは遮蔽前後の30/31以上）を求める。固定した短いつまみは変更前3条件とも不成立。通常は3条件とも1クリック、開いた手と通過と奥行きだけ離した手は押下0。ドラッグは1回ずつ、長い見失いは各1回キャンセル。揺れは静止中の表示位置の横方向の平均からの絶対偏差、狙いのずれは中心までの距離、押下の遅れは閉じ始めた撮影から受信側で押すまで。いずれも作った条件内の値。

## Decision Log

[Shen らの連続ジェスチャー評価](https://pokristensson.com/pubs/ShenEtAlTVCG2022.pdf) を参考に検出数と遅れを分ける。[Ultraleap の実装の説明](https://docs.ultraleap.com/xr-and-tabletop/xr/unity/plugin/features/pinch-detector.html) と [MRTK の設定](https://learn.microsoft.com/windows/mixed-reality/mrtk-unity/mrtk2/supported-devices/leap-motion-mrtk) のように開始と保持で境界を分ける案を先に試す。既存の距離と直前の状態を使え、Pi4の推論は増えない。[離し始めの位置を使う研究](https://link.springer.com/article/10.1007/s10055-021-00543-0) の案は、記録にドラッグがなく終点を照合できないので保留。吸い付きの範囲拡大も、隣のボタンを押す危険があるので見送る。

## Plan of Work

調整用とは別の移動記録と、操作を決めた試験で確認する。業務画面は指入力を切ったまま残し、業務アプリと保存処理を含まない試験用の一時タブに「着」と同寸のボタンを1個置く。通常5回、短く5回、触れずに寄せるだけ3回、開いた手で5往復、空白で左右にドラッグ3回。時刻、狙い、実際の対象、ボタンの位置と大きさ、画面の版を記録し、つまみを試していない時間の誤押下も数える。端末で手検出を同時に動かし、KB-470 の処理時間と30・50ms超の描画割合を比較する。

## Idempotence and Recovery

試験は端末に接続せず、本番に書き込まない。集計だけを残す。端末での追加試験は調整後に行い、終了後は元の版と設定に戻す。

## Artifacts and Notes

実機の映像、点、配置ファイルはリポジトリ・PR・外部サービスに出さない。正解ラベルなしで成功率は推定しない。

## Outcomes & Retrospective

検証環境だけの変更。integrationPending。判定の変更、CI、統合、反映は別途確認する。
