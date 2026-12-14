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

`HERDR_CHILD_PANES_DEBUG=true`（または前後に空白のない`1`／`yes`。大文字小文字は区別しません）を指定すると、許可済みRuntime Eventと結果を`$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl`へ書き込みます。記録するのは固定分類、一時的な数値相関値、制限された時間／件数／真偽値だけです。Credential、Session ID、Pane ID、会話／Tool内容、任意Event Payload、例外文は含めず、TUIのstdout／stderrにも出しません。

DirectoryとFileの権限はそれぞれ`0700`と`0600`です。所有者、権限、File形式、Symlinkの検査に失敗した場合は書き込みを拒否し、容量が1 MiBに達すると追記を停止します。同じOSユーザーから読めるローカルDataです。削除する場合は、Logだけを次のCommandで消してください。

```sh
rm -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl"
```

診断を消す目的で親の所有権／Recovery state Directoryを削除しないでください。診断の書き込み失敗は無視し、Pane管理を妨げません。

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
