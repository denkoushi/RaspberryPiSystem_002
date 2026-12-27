# KB-471: 製番ボードの操作が、1台分割で棒が増えてから遅い(全件の計算を「変わった所だけ」にする)

- Status: `active`
- Scope: キオスクの製番ボード(`apps/web/src/features/kiosk/grindingPlanningBoard`)。Raspberry Pi 4 のブラウザでの、並べ替え・移動・「戻す」・完了・放置中の応答。通常の端末とローカル運用の端末の両方。
- 汎用の進め方: [件数が増えて遅くなった画面を軽くする方法](../guides/large-data-responsiveness-method.md)。この KB には、製番ボードに固有のことだけを書く。
- 関連: [KB-439](./KB-439-planning-board-due-sort-performance.md)(納期順のフロント処理)

## Context

2026年12月、1台分割で切削の棒が約11,700本(うち 021 が約6,400本)に増えた。棒を1本動かして見えるまで 1.1〜1.3秒、チップの長押し完了 1.1〜1.2秒、触らなくても30秒ごとに最大 約0.8秒固まった(仙台01・stonebase01)。目標は、どの機械の組み合わせでも、操作してから見えるまで1秒以内。

## Symptoms Or Trigger

- 1本しか変わっていないのに、描き直しのたびに約20か所が、それぞれ全件を計算していた。
- 1回の操作で画面全体の描き直しが9〜10回起きる。重い計算が走る場面は次のとおり。
  1. 離した直後(`alternateRank` と `orderPinned` が変わる)
  2. 「戻す」だけ: 端末の記録に書いた後、番号がもう一度変わる(並びは同じ)
  3. 送り終わった後: `itemRevision` と `version` だけが変わる
  4. 読み直しの後: 中身は同じで、返事の並びが少し違うだけ
  5. 完了: 1件が一覧から消える。全体の計算が、見える前と後の2回走る
  6. 30秒ごとの時計: `now` が進み、全部の棒の時刻が動く

## Root Cause

React の `useMemo` は、入力の参照が1つ変わると全部を計算し直す。棒が少ない間は目立たなかったが、件数に比例して遅くなる計算が約20か所に散らばっていた。1か所ずつ軽くしても、残りの合計が大きいので体感は変わらなかった。

## Investigation

試したことと、分かったこと。同じ所を回らないために残す。

- 棒の位置だけを直した版では、並べ替えは 1.06〜1.36 → 0.89〜1.09秒にとどまり、送り始めは早くならなかった。棚・折り返し・ページ側まで重ねて 0.59〜0.72秒になった。
- PC の CPU を絞った秒数は、端末との比が操作によって約1.5〜3.7倍とばらつき、使えなかった。完了の全体計算と、端末の記録の全件比較は、PC の CPU の記録で見つけた。
- 長押し完了を「約0.1秒」と誤って報告したのは、`requestAnimationFrame` の引数で測っていたため。
- 開いたままの仙台01 のメモリは 101 → 102 → 128 → 103MB と動いた。128MB だけを見て「まだ漏れている」と書いたのは誤りだった。
- 最初の版には、読み直しで同じ中身の行が新しい物として届いた後に棒を動かすと、棒が重なる・消える不具合があった。乱数の試験がこの形を作っていなかったため通り、第三者のレビュー2件が見つけた。

## Fix

共通の形: 前回の入力と結果を1世代だけ持ち、変わった件を見つけ、そこだけ直す。**決めきれないときは、今までの全体の計算に落とす。**

- [#4103](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4103) 棒の位置: 変わった棒を列から抜いて差し込み、並びか時刻が変わる所から先だけ置き直す(`gantt/planningBoardForwardChanges.ts`)
- [#4108](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4108) 完了と機械をまたぐ移動: 元の列、行き先の列、前工程でつながる列だけ直す(`gantt/planningBoardForwardMembership.ts`)
- [#4104](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4104) 下の棚: 変わった製番の列だけ作り直す。色の表が毎回新しい物になり、棚の全体が描き直されていたのも直した
- [#4105](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4105) 折り返しと表示: 段には「どの棒が入るか」だけを持ち、切り出しと目盛りは描く段だけで行う(`gantt/useSharedFoldedRows.ts`)
- [#4107](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4107) ページ側: 絞り込みや数え上げを、変わった棒だけで更新する(`planningBoardItemChanges.ts` の `useItemPass`)
- [#4106](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4106) 端末の記録: 画面がもう比べた行を比べ直さない(`offline/planningBoardDifference.ts`)
- [#4110](https://github.com/denkoushi/RaspberryPiSystem_002/pull/4110) 時計: 30秒ごとの描き直しを `startTransition` で割り込める形にする(`offline/usePlanningBoardNow.ts`)。計算の量は減らない

## Validation

stonebase01 の実機、2026-12-27 18:33〜18:44 JST。本番から控えた盤面を端末の中の練習用サーバーで動かし、今までの版と交互に2回ずつ。操作してから見えるまでの秒数。

- 021 の並べ替え 1.19〜1.33 → 0.72〜0.77
- 「戻す」 0.76〜0.96 → 0.39〜0.49
- 021 → 022 の移動 1.02〜1.16 → 0.72〜0.90
- 長押し完了 1.07〜1.08 → 0.81〜0.86
- 並べ替えのすぐ後の完了 1.02〜1.57 → 0.73〜0.84
- 離してから送り始めるまで 1.84〜2.42 → 1.62〜1.67

503 の1台表示と通常の方式の端末でも、測った操作は全部1秒以内(17:59〜18:11 JST)。

結果が同じことは次の2つで確かめた。

- 乱数の盤面で、変わった所だけ直した結果と、最初から計算した結果が毎回同じ(各300通り。vitest に残してある)
- 時計を止めた2つの版の画面を、見えている部品の全部(文字・場所・大きさ・色)で比べる。2台表示、1台表示、全部の機械などの6通り、最大17場面

## Prevention

製番ボードを変えるときに守ること(理由は汎用の進め方の 5 と 6)。

1. 棒の一覧から何かを作る計算は、全件をなめる `useMemo` で足さず、`useItemPass` か同じ形にする。
2. 棚や段の部品に渡す `Map`・配列は、中身が同じなら前の物を渡す(例: `useStableSeibanColors`)。
3. 並びが同じでも、棒が持つ `item` は最新にする。`version` と `itemRevision` は保存に使う。
4. 並べ方の決まりは `sortMixedPlanningBoardLane`、`sortPlanningBoardSeibans`、`mergeVisibleResourceOrder` などの今ある関数を呼ぶ。
5. 比較試験の乱数には、固定、交互、テスト加工、取付中、入荷待ち、機械またぎも入れる。
6. 通常の端末とローカル運用の端末の両方で見る。練習用のサーバーでは、通常の端末は `LOCAL=0 OFFLINE=0`(`LOCAL=0` だけだと圏外表示が有効のまま)。

## How To Measure

道具は Mac の `~/.claude/handoff/planning-board-scratch/keep/lab`(使い方は同じ場所の `README.md`)。本番から控えた盤面を含むので、リポジトリには入れない。

1. `build-lab.sh <名前> <枝…>`: いくつかの枝を main に重ねた版を作る。
2. `pc-lab <名前> <版> PROF=1 OPS=CDG`: Ubuntu PC で動かして CPU の記録を取り、`inc.mjs` で元の関数名の内訳にする。重い順に直す所を決める。
3. `cmp-all.sh <前の版> <新しい版> <名前>`: 6通りの画面を部品ごとに比べる。`cmpshow.py` で違いの中身を見る。全部が同じ向きに1画素ずれるだけなら、開いた時刻の差。
4. `m-all.sh <端末> <前の版> <新しい版>`: 実機で交互に測る。**合否はここで決める。**
5. `../leak/pc-leak2`: 取り込みを繰り返したときのメモリを PC で見る。

## Open Items

- 工程ごとの完了と、納期・工数・入荷の変更は、今も全体の計算に落ちる。
- 時計が進むたびの全体の計算そのものは残っている。列ごとに作業時間の積み上げで持ち、描く時に今の時刻へ直す形なら無くせる見込み(未着手)。
- 列の先頭の棒を完了にすると、その列の後ろが全部ずれるので、列の長さに比例した計算が残る。
- 本番の仙台01 での秒数は、反映の後に確かめてここへ書く。

## References

- `apps/web/src/features/kiosk/grindingPlanningBoard/gantt/planningBoardForwardChanges.property.test.ts`
- `apps/web/src/features/kiosk/grindingPlanningBoard/planningBoardItemChanges.differential.test.ts`
- `apps/web/src/features/kiosk/grindingPlanningBoard/gantt/useSharedFoldedRows.property.test.ts`
