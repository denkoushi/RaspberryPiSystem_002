キオスク取説の manifest にある `sourceSha256`(元の画面の指紋)だけを、main の今の内容で取り直す自動 PR です。`.github/workflows/kiosk-sop-source-refresh.yml` が1日1回作ります。取説の画像と HTML は変えません。CI の `kiosk-sop` ジョブが、取説を作り直して今の画像・HTML・位置と一致することを確かめます。

## Deploy impact declaration

<!-- deploy-impact:start -->
| Item | Declaration |
| --- | --- |
| Risk | ui-logic |
| Target machines | pi5 |
| Changed surfaces | web |
| Required files/artifacts | N/A: only the sourceSha256 value in the committed kiosk SOP manifest.json files changes |
| Database | no: no schema or data change |
| Secrets/config delivery | no: no secret or config change |
| Success evidence | CI kiosk-sop job regenerates the manuals and matches the committed images, HTML and geometry |
| Rollback/cleanup | N/A: revert this PR; the next daily run recomputes the value |
| Production verification | N/A: the manual pages shown on the kiosk do not change |
<!-- deploy-impact:end -->

## Test plan

- Commands and environments: `node scripts/kiosk-sop/source-digest.mjs refresh` on main (GitHub Actions)
- Evidence: CI checks of this PR
- Not run / reason: no manual check; the generated manuals are unchanged
