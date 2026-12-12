# KB-466: 研削の声の質問で「研削」が「検索」になる(同音語)を業務 LLM の採点で選ぶ

- Status: active
- Scope: 研削アプリ(Xperia)の声の業務チャット。`POST /api/assembly/procedure-documents/dictation/transcribe` の `context=grinding-chat`
- Context: 2026-12-12 14:22 JST、研削の Xperia で「今日の研削の予定は?」が「今日の検索の予定は?」と文字になり、業務チャットが検索の質問として答えた。

## Symptoms Or Trigger
- けんさく(研削/検索)は同じ読み。Whisper(whisper.cpp v1.9.5 large-v3-turbo、DGX の本番 whisper-server)は文脈なしでは「検索」を選ぶ。
- 研削アプリは文字起こしの `text` だけを使う。これまで API は `text` に聞いたままの文を返し、「研削」への置き換えは `alternatives` に入れるだけだったため、画面とチャットには「検索」が届いていた。

## Investigation
DGX の本番 whisper-server に、業務の質問(`questions.tsv`、合成音声9声×33文=297件)、別に作った質問(`holdout.tsv`、9声×25文=225件)、公開音声 FLEURS ja(CC-BY 4.0、1000件)を流して測った。台本は `scripts/analysis/voice-homophone/`。

| 方法 | 研削の文が「研削」 | 検索の文が「検索」 |
|---|---|---|
| 手がかり(Whisper の prompt)無し | 0/180、別の質問 0/135 | 45/45 |
| 本番の単語並びの手がかり | 4/180、別の質問 0/135 | 45/45 |
| 文の形の手がかり | 13/180 | 45/45 |
| 単語並び + 業務 LLM の採点(本番と同じ候補の作り方) | 173/180、別の質問 133/135 | 42/45、別の質問 45/45 |

- 研削とも検索とも関係ない業務の文(72件と45件)は、採点後も「研削」が混ざらなかった。人の声で「検索」が正しい FLEURS の2文も「検索」のまま。
- 採点で残った誤り: 音そのものが「検査」「新作」と聞こえたもの(候補に「研削」が出ない)と、「伝票」が「燃料」と聞こえた後の「この燃料を検索して」→研削。
- 単語並びの手がかりは FLEURS の文字誤り率を 4.3% → 5.1% に上げ、無関係な文に「研削」が10件混ざった(砂漠→研削 など)。一方、業務の「その他」の文では誤り率が 0.169 → 0.071 に下がった。手がかりの形の見直しは別の変更で、同じ台本で測ってから行う。
- 採点1回は 0.5〜0.7 秒。

## Root Cause
同音語は音だけでは決まらない。Whisper の prompt では文脈として効かず(上の表)、聞いたままの文を返していた。

## Fix
`ProcedureSpeechToTextService`(`grinding-chat` だけ)で、聞いた文と同音語の置き換え候補(最大3組の置き換えの組み合わせ、業務用語の範囲は置き換えない)を、業務 LLM(`business_hermes` の provider とモデル、`/v1/completions` の `echo`+`logprobs`)に「研削工程の作業者が業務チャットに声で質問した文」という前置きを付けて採点させ、一番点の高い文を `text` にする。残りの候補は `alternatives` に入れ、選んだ文と次の候補の点数の差を `scoreMargin` で返す(差が小さいときだけアプリで2択を出すために使う。アプリ側は別の PR)。ログには置き換えの組・選ばれた方・点数の差だけを残す。

- 1.5 秒で答えが無い、業務 LLM が止まっている、失敗したときは、前の動き(聞いたままの `text` と置き換え候補)に戻り、`assembly_procedure_speech_homophone_scoring_failed` を記録する(文は記録しない)。
- 業務 LLM は on_demand だが業務用途は止めない方針のため、普段は動いている。Pi5 や DGX の再起動の直後など、最初の業務チャットの前は採点されず「検索」のまま届くことがある。

### 言い直しの記録(聞き違いを人に聞かずに集める)
研削アプリは声の質問を業務チャットへ送るとき、`inputMode=voice` と文字起こしの候補(`speechAlternatives`、先頭3件)を付ける。業務チャットの route は答えを作る前に、待たずに `recordVoiceQuestionTurn`(`procedure-speech-voice-turns.ts`)を呼び、`ProcedureSpeechVoiceTurn` に質問文・候補・直前の質問(同じ相談で120秒以内)との間隔と似ている度合いを残す。直前の質問と比べて、同音語を揃えると同じで元の文が違うときは `homophoneRephrase=true`(聞き違えて言い直した印)。記録の失敗は warn だけで、答えには影響しない。答えの前に記録するのは、取りやめてすぐ言い直したとき(前の質問が裏で動いていて BUSY で返る)も聞いた順に並べるため。数字の間の小数点は比べるときも残す。
- 文字起こし側で記録しないのは、研削アプリが声で候補を選ぶ操作でも同じ文字起こし(`grinding-chat`)を使い、質問と見分けられないため。
- この記録は、業務の言葉の一覧と回帰テスト(合成音声)を増やすときの材料にする。

## Validation
- 単体テスト: `apps/api/src/services/assembly/__tests__/procedure-speech-to-text.service.test.ts`、`procedure-speech-rescorer.test.ts`(「今日の検索の予定は?」→研削、「製番で検索して」→検索のまま、失敗時は元の動き)。
- 本番モデルでの確認(DGX、`rescore.py` の `choose`): 「今日の検索の予定は?」→「今日の研削の予定は?」(-25.64 / -14.17)、「製番で検索して」→そのまま(-13.77 / -21.12)、「伝票を検索したい」→そのまま、「けんさくの予定」→「研削の予定」。
- 反映後は API のログで `assembly_procedure_speech_homophone_candidate` の `chosen` と、`..._scoring_failed` が出ていないかを見る。

## Open Items
- 反映後に、Pi5 の API から業務ゲートウェイ経由の採点が通ることと所要時間を確かめる(測ったのは DGX 上で vLLM を直接呼んだ時間。ゲートウェイの受付の分は含まない)。`..._scoring_failed` の `reason`(timeout / failed / unavailable)で切り分ける。
- 業務 LLM を別のモデルに切り替えたら、`/v1/completions` が echo+logprobs を返すかを確かめる。返さないと毎回前の動きに戻る。
- 同じ語が1文に2回出る文(例: 「検索の予定を製番で検索して」)は、全部置き換えるか全部そのままかの候補しか作らない。出現ごとの候補は読みが1音違う候補と合わせて後の PR で。
- 採点だけを止めるスイッチは無い。止めるときは `PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED` で手がかりと候補ごと止める。
- `scripts/analysis/voice-homophone/rescore.py` の表と前置きは API 側の写し。API を変えたら台本も直す。
- 手がかりの単語並びの形の見直し(上の FLEURS の混入)。

## 追記 2026-12-12: Whisper の繰り返し崩れを数える
- 事例: 研削の Xperia の声の質問が「一つ目の内容は、数値が分からないとき、数値が分からないとき、…」と同じ句の繰り返しになり、文字起こしに 6.1 秒(普段は 1 秒未満)かかった。音声は残っていない。
- 本番の whisper-server(whisper.cpp v1.9.5)は既に、前の文脈を使わない(`no_context`)、崩れたら温度を 0.2 ずつ上げてやり直す(`entropy_thold` 2.4、`temperature_inc` 0.2)設定で動いている。6.1 秒はこのやり直しの分と見られる。VAD(無音・雑音を切る)と `suppress_nst` は使っていない。
- DGX の評価台本で、合成音声 90 本(言いよどみ、末尾の無音 3〜6 秒、雑音)を手がかりあり/なしで流したが、繰り返しは 1 件も出なかった。再現しないため、直し方はまだ決めない。
- 数え方: 句読点を除いた文で、3 回以上出る 4〜12 文字の句が占める割合。事例は 0.67、評価の 3,521 件は最大 0.30。0.5 以上で `assembly_procedure_speech_repetition_loop`(context、割合、文字数、recognitionMs。文は残さない)を記録する。gzip の圧縮率 2.4(OpenAI Whisper の基準)は日本語の普通の文でも 2.59 になり使えない。
- 次: 記録の件数と recognitionMs を見て、DGX 側の VAD などを `DGXSparkControlPlane` の別 PR で試すか決める。

## References
- `apps/api/src/services/assembly/procedure-speech-voice-turns.ts`(言い直しの記録)
- `apps/api/src/services/assembly/procedure-speech-to-text.service.ts`、`procedure-speech-rescorer.ts`、`procedure-speech-homophones.generated.ts`
- `scripts/analysis/voice-homophone/`(`run_eval.py` 認識、`rescore.py` 採点、`questions.tsv`、`holdout.tsv`。音声と結果は DGX の `~/voice-eval`)
- `docs/decisions/ADR-20261011-procedure-voice-input.md`
