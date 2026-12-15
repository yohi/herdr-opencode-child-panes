# 運用

[English version](../docs/operations.md)

> [!NOTE]
> この文書は [English version](../docs/operations.md) の日本語訳です。
> 内容に相違がある場合は、英語版を権威あるものとします。

このマニュアルでは、`herdr-opencode-child-panes` の日々の運用をカバーします。正確な動作については [SPEC.md](../SPEC.md) を、セットアップについては [getting-started.md](../docs/getting-started.md) を参照してください。

## 監視 / 期待されるログ

このプラグインは、ライフサイクルイベントと警告をログに出力します。

- 子セッションの登録（`waiting_activity`）。
- ペインの分割とアタッチの試行。
- アタッチの成功または失敗。
- アイドルタイマーの開始とキャンセル。
- ペインのクローズと最終状態（`closed`、`failed`、`ignored`）。

## Runtime診断File

`HERDR_CHILD_PANES_DEBUG=true`（または前後に空白のない`1`／`yes`。大文字小文字は区別しません）を指定すると、許可済みRuntime Eventと結果を次の場所へ書き込みます。

```sh
$HOME/.local/state/opencode-herdr-child-panes/diagnostics/instances/<runtime-instance-id>/runtime-diagnostics.jsonl
```

Runtime InstanceごとにUUIDのDirectoryを使います。RootとChildのRecordは診断専用Runtime Instance IDと一時的なRoot／Child数値相関値を共有し、Passive Child Launcherもその値を引き継ぎます。RecordにはRuntime Instance ID、Process ID、Process開始時刻、Build Identity、時刻、許可済みの結果を含みます。相関値は観測専用で、所有権や実行権限を与えません。

Recordに含むのは固定分類、一時的な数値相関値、制限された時間／件数／真偽値だけです。Credential、Session ID、Pane ID、会話／Tool内容、任意Event Payload、例外文は含みません。診断状態の警告には固定された非機密文だけを使い、stderrへ出力します。診断の失敗によってPane管理の結果は変わりません。

DirectoryとFileの権限はそれぞれ`0700`と`0600`です。所有者、権限、File形式、Symlinkの検査に失敗した場合は書き込みを拒否します。Instance単位の容量は256 KiB、`diagnostics`以下の合計容量は8 MiBです。優先度の低いSummary Recordは、重要Record用の予約枠（Instanceごとに16 KiB、合計1 MiB）を消費しません。Noise Eventは128件単位でSummaryにします。

非同期Writerの待機量は実行中の書き込みを含めて64 KiBまでで、重要Record用に最大16 KiBを予約します。受け入れられなかったRecordは破棄され、書き込み済みとして扱いません。Pane管理を止めることもありません。待機Queueの逼迫時は、Instanceごとに最大1回の警告を出します。Instanceまたは合計容量の上限を検出すると、そのRuntime Instanceは以後の診断I/Oを停止します。容量上限を緩和して復旧することはありません。

Quota書き込みでは`diagnostics`直下の共有`.quota-lock` Directoryを使います。Lock取得は5 ms間隔で最大20回試行します。取得できない場合は診断を停止し、固定警告を1回出します。Lockを削除したり、他のWriterから奪ったりしません。プロセスの異常終了後にLockが残ることがあります。診断の停止やRecordの欠落は、Runtime起動、認証、所有権検証、Pane操作の失敗を意味しません。同様に診断Recordがないことも、それらの処理が成功した証拠にはなりません。

旧形式の単一Logは`$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl`です。既存Logは保持し、移行・上書きしません。`diagnostics`以下に残るため、合計Quotaには引き続き含まれます。

### 診断Evidenceの保全・確認・整理

整理前に、対象のInstance Directoryへ書き込むRuntimeを停止してください。所有者だけが読める新規Archive先へ退避し、既存Archiveは上書きしないでください。`INSTANCE_ID`には対象のUUIDを、`ARCHIVE_ROOT`には未使用の場所を指定します。

```sh
umask 077
test ! -e "$ARCHIVE_ROOT"
mkdir -m 700 -- "$ARCHIVE_ROOT"
cp -R -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/instances/$INSTANCE_ID" "$ARCHIVE_ROOT/"
```

退避が完了したことを確認した後に限り、Quotaを空けるため対象のJSONL Fileだけを削除できます。親Directoryは削除しないでください。

```sh
rm -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/instances/$INSTANCE_ID/runtime-diagnostics.jsonl"
```

`diagnostics`、`instances`、その親Directoryを一括削除しないでください。別領域にある所有権／Recovery state（`$HOME/.local/state/opencode-herdr-child-panes/recovery`）も削除してはいけません。診断と所有権／Recovery stateは別のデータです。

### 残留Quota Lockの復旧

古いLockの自動復旧は行いません。Lock自体にはProcessの生存性を安全に確認できる情報がないため、経過時間やPIDだけを理由に削除してはいけません。対象Runtime Writerを停止し、このDiagnostics Rootへ書き込めるProcessが残っていないことを別途確認してください。確認できない場合はLockを保持し、診断を停止したままにします。Writerが残っていないと確認できた後に限り、対象Lockが実Directoryで、現在のUserが所有し、Privateな権限であることを調べて削除します。

```sh
set -eu
DIAGNOSTICS_ROOT="$HOME/.local/state/opencode-herdr-child-panes/diagnostics"
LOCK="$DIAGNOSTICS_ROOT/.quota-lock"
test -d "$LOCK"
test ! -L "$LOCK"
test "$(stat -c '%u' -- "$LOCK")" = "$(id -u)"
test "$(stat -c '%a' -- "$LOCK")" = 700
rmdir -- "$LOCK"
```

再帰削除を使わず、生存中のWriterがいる可能性がある場合はLockを消さないでください。所有権／Recovery Markerも削除しないでください。確認または`rmdir`に失敗した場合は強制復旧せず、対象を保持して調査してください。

許可リストに登録されたライフサイクルEventにより、RootとChildの動作を区別できます。

- `root.pulse` はRoot Evidence Pulseの発行または失敗を記録します。各Recordには時刻、PulseのTTL（`ttlMs: 5000`）、2回目以降は前回成功したPulseからの経過時間（`elapsedMs`）を含みます。
- `child.heartbeat` はChild Status更新を `active`、`route-only`、`cleared`、`failed` のいずれかで記録します。Status更新成功時は時刻、TTL（`ttlMs: 5000`）、前回成功した更新からの間隔（`elapsedMs`）を含みます。
- `child.evidence` はRootによるChildの受理（`accepted`）、Freshness拒否（`stale`）、その他の検証拒否（`rejected`）を記録します。
- `child.lifecycle` はアイドルTimerの開始／キャンセル、Idle Closeの要求／結果、`reopenable`／`closed`への状態遷移、確認済みCapacity解放、Close失敗後のCapacity保持を記録します。`count`はTimer開始時には設定Grace Period、Capacity Eventでは引き続き使用中の管理枠数を示します。

これらのRecordで使うChild相関値は一時的な数値のみです。Session ID、Pane ID、StatusのPayloadは含まれません。Root PulseはChild Heartbeatとは別のEventです。この診断追加によってOpenCode 2.5.1限定利用で自動Idle Closeが有効になることはありません。

## アイドルタイムアウトの動作

子ペインは、`HERDR_CHILD_PANES_IDLE_MS` ミリ秒（デフォルト `10000`）アイドル状態が続いた後に閉じられます。

- V2.3.2 の execution.succeeded／failed／interrupted（user、superseded、inactivity）、または従来の idle イベントでアイドルを検知します。shutdown 中断ではクローズを開始しません。Guard による所有権検証は維持します。
- 対応する Native V2 アクティビティ（`session.execution.started`、`session.step.started`、`session.text.started`、`session.reasoning.started`、`session.tool.called`）は内部の `session.status: busy` に変換されます。`spawning` 中は遅延クローズを解除し、`idle_pending` 中はクローズタイマーをキャンセルしてアタッチを維持します。生の busy ステータスや従来の `message.*` は Native の作業信号ではありません。
- 猶予期間満了後に Guard でクローズが確認できると `reopenable` となり、対応する V2 アクティビティで同一セッションを再表示できます。アタッチ・クローズの確認後は、B05 で証明できる右側縦スタックに限定して有界な均等化を試みます。未知・他 Owner の Pane や証明できない形状では Resize を省略します。
- タイマーはメモリ上にあります。OpenCode が再起動すると、保留中のタイマーは失われます。すでにアタッチされているペインは、セッションが削除されるか再びアイドルになるまで開いたままです。

## OpenCode 2.5.1限定利用

限定利用ではChild生成、Attach、Status表示、Guarded Rollback、Session削除確認後のCleanupを利用できます。Heartbeat継続性と正常Idle Closeの理由・Registry遷移が不明なため、自動Idle Close Timerは開始しません。`HERDR_CHILD_PANES_IDLE_MS`はこの状態では適用されません。

管理中のChild Paneを手動で閉じないでください。外部CloseはすぐにRegistryへ反映されず、`attached`状態と容量予約が残る場合があります。無関係なPaneや代わりのPaneをプラグインがCloseする根拠にはなりません。状態が不明な場合は限定利用を無効にし、残存PaneとRootのRecovery状態を確認してから再起動してください。

TUIはProfile、環境不足、Version・認証、所有権、限定管理の状態を非機密Toastで表示します。Credential、Authorization Header、会話・Storage本文、生のSession IDは表示しません。Toastが表示されない理由にはPlugin未ロードも含まれます。

## 容量制限

同時に管理する子ペインの最大数は、`HERDR_CHILD_PANES_MAX`（デフォルト `4`）で制御されます。

- 上限を超えた要求は、理由 `capacity_limit` で `ignored` として記録されます。
- 子セッション自体には影響せず、可視化だけがスキップされます。
- 外部で閉じられたPaneは即時にRegistryへ反映されず、容量を消費し続ける場合があります。
- ミューテーションは直列化されるため、並行イベントで上限を超過することはありません。

## リトライと失敗の動作

- **分割失敗**: セッションは `failed` に移行します。子セッションは引き続き実行されます。
- **アタッチ失敗**: 孤立ペインを避けるため、直後に分割したペインを閉じ、セッションを `failed` に移行します。
- **クローズ失敗**: バックオフ付きで有界リトライされます。リトライを使い切ると、セッションは理由 `close_failed` で `failed` に移行します。
- Herdr CLI のエラーは OpenCode をクラッシュさせることはありません。プラグインは警告をログに出力し、影響を受けた子の処理を停止します。

## セキュリティに関する注意

- `herdr pane run` に渡すコマンドはシェル引用されるため、イベント由来のセッション ID からシェル構文を注入できません。
- アタッチログには、サーバー URL を origin までに短縮したもののみ表示されます。クレデンシャル、クエリ文字列、フラグメントはログに残りません。
- `OPENCODE_SERVER_PASSWORD` と `OPENCODE_SERVER_USERNAME` は `opencode attach` 子プロセスへのみ継承されます。プラグインが読み取ったり保存したりすることはありません。
- B05 の確認では Root の同一 Tab 全体の Layout を読み取り、Root と所有済み Child の Identity を検証します。読み取りは変更権限を意味せず、Herdr の変更操作は既存 Guard に従います。未知・他 Owner の Pane や証明できない形状では Resize を行わず、Root はクローズしません。操作前後に再検証し、クローズ成功後は対象 Pane の消失を確認します。非原子的 TOCTOU の制約は残ります。

## 現在の制限

- 使用する分割方向は `right` と `down` のみで、Herdr の対応方向に一致します。
- アイドルタイマーはメモリ上にあり、OpenCode の再起動時に失われます。
- `message.part.delta` イベントは防御的に処理されますが、現行 SDK のイベント union には含まれません。
- 実 Herdr バイナリを使う統合テストは `HERDR_BINARY` 環境変数でゲートされ、未設定時はスキップされます。
- ネストした子セッションも追跡されますが、可視化の深さは同じ容量上限の対象であり、深さ優先の順序は保証されません。

## トラブルシューティングチェックリスト

| 症状 | 確認項目 |
| --- | --- |
| ペインが表示されない | `HERDR_ENV` と `HERDR_PANE_ID` が存在すること、`HERDR_CHILD_PANES` が無効化されていないこと。 |
| ペインは開くが空欄のまま | 新しいペイン内で `opencode` が `PATH` 上にあり、OpenCode サーバーに到達できること。 |
| ペインが多すぎる | `HERDR_CHILD_PANES_MAX` の値と現在のライブレイアウト。 |
| アイドルなペインが開いたまま | `HERDR_CHILD_PANES_IDLE_MS`、新しいアクティビティでタイマーがリセットされていないか。 |
| アタッチログにサーバー詳細が表示されない | 仕様通り: クレデンシャルとクエリ文字列は意図的に削除されています。 |
| 外部で閉じたペインでプラグインの動作がおかしくなる | OpenCode を再起動し、新しい子のレイアウト状態を再構築します。 |
