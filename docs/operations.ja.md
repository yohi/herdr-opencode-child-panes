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

これらのRecordで使うChild相関値は一時的な数値のみです。Session ID、Pane ID、StatusのPayloadは含まれません。Root PulseはChild Heartbeatとは別のEventです。承認済み製品Profileの自動Idle Closeは製品TUI Entryと通常Policyに従います。`HERDR_CHILD_PANES_LAB_IDLE_CLOSE`はLab Entry専用で、製品Entryを制御しません。

## アイドルタイムアウトの動作

子ペインは、`HERDR_CHILD_PANES_IDLE_MS` ミリ秒（デフォルト `10000`）アイドル状態が続いた後に閉じられます。

- V2.3.2 の execution.succeeded／failed／interrupted（user、superseded、inactivity）、または従来の idle イベントでアイドルを検知します。shutdown 中断ではクローズを開始しません。Guard による所有権検証は維持します。
- 対応する Native V2 アクティビティ（`session.execution.started`、`session.step.started`、`session.text.started`、`session.reasoning.started`、`session.tool.called`）は内部の `session.status: busy` に変換されます。`spawning` 中は遅延クローズを解除し、`idle_pending` 中はクローズタイマーをキャンセルしてアタッチを維持します。生の busy ステータスや従来の `message.*` は Native の作業信号ではありません。
- 猶予期間満了後に Guard でクローズが確認できると `reopenable` となり、対応する V2 アクティビティで同一セッションを再表示できます。アタッチ・クローズの確認後は、B05 で証明できる右側縦スタックに限定して有界な均等化を試みます。未知・他 Owner の Pane や証明できない形状では Resize を省略します。
- タイマーはメモリ上にあります。OpenCode が再起動すると、保留中のタイマーは失われます。すでにアタッチされているペインは、セッションが削除されるか再びアイドルになるまで開いたままです。

## OpenCode 2.5.1候補Branchと限定受入

Issue #68の候補Branchでは固定`candidate-a-local-service-2.5.1`
Profileを`VERIFIED`／`APPROVED`とし、`defaultEnabled: false`を維持します。
これはBranch内だけの状態で、`master`や公開PackageのPolicyではありません。
Human Ownerの最終採用判断は未完了です。明示Profile・機能選択と登録済み
Local Serviceでの新しい認証が必要です。既存のOwnership、Authority、
対象Identity、Replay、Executable Attestation、Guarded Rollback、Close検証は
変更していません。
自動Profile選択の明示Opt-inには`HERDR_CHILD_PANES=true`またはBoolean値の
`options.childPanes.enabled: true`を使用できます。環境変数またはOptionの
どちらかに明示的な無効化があれば、他方の有効化より優先されます。
Profile選択はRuntime認証やHerdr操作許可とは別です。

通常製品の`./tui` Entryでは、この承認済みProfileに対して
`HERDR_CHILD_PANES_IDLE_MS`後に自動Idle Closeを実行します。別Entryの
`src/lab-tui.ts`は`dist-lab/`へ別Buildされる未配布Lab用です。Packageの
`./tui` Exportから選択されません。`HERDR_CHILD_PANES_LAB_IDLE_CLOSE`と
`HERDR_RUNTIME_LAB_ID`はLab Entryに限定され、製品機能の有効化には使いません。
Lab Entryの自動Idle Closeは、値が正確に`1`で有効なLab IDがある場合だけ有効です。
Runtime Lab ImageにはBuild時のEntry ModeをLabelとして記録します。`start`は
Container起動前にLabelを読み取り、欠落・未知・取得失敗・不一致を拒否します。
このLabelが示すのはEntry Modeだけで、Artifact SHA-256やRuntime Build Identityの
一致を証明するものではありません。

候補Branchの隔離MAX=1評価は**PARTIAL**です。

| 受入項目 | 結果 |
| --- | --- |
| 製品`./tui` Artifact／Build Identity | 通常の`./tui`を隔離Lab内で使用。Runtime診断のIdentityは`sha256:707c571b84cddd82cc9ec1a30775252f38e419f1c910804bbe5d054b85f5d863`。評価Worktreeの`dist/tui.js` SHA-256は`d57891afe172eb1dc223e11709e347023d0b36db3d737884ffb939805588c569`。 |
| 有効化、登録Service認証、Ownership | 隔離試行でPASS。承認済みActivation、一致Version、Credential-present分類、Authenticated、Ownership-validを診断で確認。Credential値は読み取っていません。 |
| Child A Attach、Heartbeat、完了、正常Idle Close、容量解放 | 保存診断でPASS。Attach／Completion Evidence、active Heartbeat 10件、相関した`idle-close-confirmed`、`capacity-released`、`idle-reopenable`を確認。 |
| `agent_prompt_stalled`発生境界 | Rootの`herdr agent prompt ... --wait`操作が`agent_prompt_stalled`を返しました。再試行なし。このCLI結果とは別にChild AのLifecycle診断は記録されています。 |
| Child Bの要求／Registration／Attach | UNKNOWN／未達。後続要求は`idle-before-registration`として記録され、Child BのRegistration・Attach成功記録はありません。 |
| Rootと他Paneの保全 | UNKNOWN。初期Root PreflightにはPane存在の記録がありますが、前後の完全なRoot／Pane Snapshotは保存されていません。 |
| MAX=2と実ホスト正式受入 | NOT_RUN。 |

Runtime Identityはロード済みJavaScript Artifact Treeから計算され、この評価Artifactに証拠を結び付けます。`master`や公開Buildとの同一性を示すものではありません。診断ArchiveにRoot／Pane Snapshotはありません。Recordがないことを成功の証拠にしないでください。この記録から追加Runtime試行は行いません。

Linux `/proc/<pid>/environ`を通じて同一OSユーザーがChildの起動時Environmentを見られるCredential残余リスクは残ります。候補承認はこのリスクを受け入れたり減らしたりしません。

機能を無効化するには`HERDR_CHILD_PANES=false`またはBoolean値の
`options.childPanes.enabled: false`を設定し、`HERDR_CHILD_PANES_AUTH_PROFILE`を
未設定にしてRoot TUIを再起動します。どちらか一方の明示的な無効化が、
他方の有効化より優先されます。Opt-in済みの場合、Profile未設定だけでは
停止しません。Rollbackでは既存Child Paneを閉じません。所有権を確認できない
Paneを閉じたり、未解決Recovery Markerを削除したりしないでください。
自動Idle Closeは完全なGuard検証を通り、Close確認後にのみ容量を解放します。

TUIはProfile、環境不足、Version・認証、所有権、管理開始の状態を非機密Toastで表示します。Credential、Authorization Header、会話・Storage本文、生のSession IDは表示しません。Toastが表示されない理由にはPlugin未ロードも含まれます。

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
