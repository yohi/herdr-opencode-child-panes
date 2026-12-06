# アーキテクチャ

[English version](../docs/architecture.md)

> [!NOTE]
> この文書は [English version](../docs/architecture.md) の日本語訳です。
> 内容に相違がある場合は、英語版を権威あるものとします。

この文書では、`herdr-opencode-child-panes` が高レベルでどのように動作するかを説明します。正確な状態機械、遷移規則、不変条件については [SPEC.md](../SPEC.md) を参照してください。

## プラグインの機能

`herdr-opencode-child-panes` は、受け入れられた子セッション（サブエージェント）を Herdr のペインとして可視化する OpenCode コンパニオンプラグインです。Herdr ペイン内で動作する OpenCode ルートセッションがサブエージェントをディスパッチすると、プラグインはルートセッションの隣に新しいペインを作成し、パッケージ化された Launcher を実行し、Passive Child TUI が既存セッションへ移動します。子セッションがアイドルになった場合、ペインは閉じられますが、OpenCode の子セッション自体は停止しません。同じ子セッションが後から再開した場合、プラグインは同じセッションに新しいペインを作成して再び可視化します。子セッションが削除されると、可視化は完全に終了します。

## Herdr + OpenCode 全体での位置づけ

このプラグインは 2 つの外部システムに依存しています。

- **Herdr** はペインレイアウトを提供します。プラグインは現在のレイアウトを読み取り、`herdr` CLI を通じて `split`、`resize`、`run`、`close` コマンドを発行します。
- **OpenCode** はセッションイベントを提供します。Native Root TUI は公開 `data.listen` を使用し、V2.3.2 の実行開始・終了、ステップ／パート開始、セッション作成・削除、従来の idle 通知を処理します。shutdown 中断は通常の終了として扱いません。
- **均等化** は追加・クローズ後の実測レイアウトに対し、Root と所有済み Child のみの右側縦スタックで実施します。他者のペイン、不明な形状、ズーム、サイズ不足では安全側に省略します。既存 Guard と非原子的 TOCTOU の制約を維持します。

管理機能は、Root Pane とそれがホストする OpenCode ルートセッションの Identity を確定し、排他的な Owner を取得できる場合にのみ動作します。既存の明示的な Opt-in と認証 Profile の検証も必要です。OpenCode の公開 TUI Client API でサーバーとセッションの Identity を読み取り、既存セッションへの移動には公開 Router を使用します。

均等化の安全性確認（B05）では、`HERDR_PANE_ID` を起点とする同一 Tab 全体の Layout を読み取り、Root Pane と所有済み Child Pane の Identity を検証します。未知の Pane、他 Owner の Pane、証明できない Layout が含まれる場合、Resize は実施しません。読み取り範囲は変更操作の許可範囲を意味しません。Herdr の変更操作は既存の Owner Generation・Pane Identity Guard を経由し、操作前後で再検証します。クローズ成功後は対象 Pane の消失を確認します。Root Pane はクローズしません。Herdr には操作時の Identity を原子的に拘束する条件がないため、非原子的 TOCTOU（B01）の制約が残ります。不明な操作結果を無条件に再試行せず、未解決の Pane は隔離して容量に計上します。

## モジュールマップと責務

| モジュール | 責務 |
| --- | --- |
| `src/index.ts` | プラグインのエントリポイント。`HERDR_ENV` と `HERDR_PANE_ID` を検証し、依存関係を組み立てます。 |
| `src/config.ts` | 環境変数を型付き設定へパース。不正な値はデフォルトへフォールバックします。 |
| `src/child-session.ts` / `src/child-session-registry.ts` | 子セッションの状態、遷移、クローズメタデータ (`closeReason`, `reopenRequested`) を追跡します。 |
| `src/root-session-resolver.ts` | 現在の Herdr ペインの OpenCode ルートセッションを解決します（短期 TTL キャッシュ付き）。 |
| `src/ownership-resolver.ts` | 新しいセッションが追跡対象のルートセッションに属するかを判定します。 |
| `src/event-resolver.ts` | OpenCode イベントからセッション ID を抽出します。 |
| `src/shell-quote.ts` | `herdr pane run` へ渡すコマンドをシェル引用します。 |
| `src/attach-launcher.ts` | `opencode attach` を構築  実行し、クレデンシャルをログから除去します。 |
| `src/herdr-client.ts` | Herdr CLI へのアダプタです。 |
| `src/pane-orchestrator.ts` | 分割/アタッチ、アイドルクリーンアップ、リトライ、容量制限、再開の引き継ぎを駆動します。 |
| `src/async-queue.ts` | Herdr ミューテーションを直列化し、並行イベントが交差しないようにします。 |

`src/direction-policy.ts` は後方互換性のために残っていますが、固定レイアウトの子ペイン生成では使用しません。

## 制御フローの概要

1. `session.created` イベントが到着します。プラグインは親を解決し、ルートセッションに属する場合はその子を `waiting_activity` として登録します。
2. 対応する最初の V2 アクティビティイベント（`session.execution.started`、`session.step.started`、`session.text.started`、`session.reasoning.started`、`session.tool.called`）が到着し、内部の `session.status: busy` に変換されます。
3. ペインオーケストレーターがセッションを獲得 (`spawning`)、容量を予約し、分割/アタッチ操作をキューに入れます。
4. `src/async-queue.ts` がミューテーションを直列化します。既存 Guard を経由して最初の Child は Root の右側、以降は右カラムの下方向に分割し、パッケージ化された Launcher を実行します。Passive Child TUI は既存セッションへ移動し、Root がアタッチを確認した後に B05 の条件を満たせば均等化を試みます。
5. V2 の実行終了イベント（`session.execution.succeeded`、`session.execution.failed`、`session.execution.interrupted` の `user`／`superseded`／`inactivity`）または従来の idle 通知を受信すると、アタッチ済みセッションを `idle_pending` に遷移させ、設定された猶予期間後のクローズをスケジュールします。`shutdown` および未知・欠落理由の中断はクローズ信号にしません。`spawning` 中の idle はアタッチ後の遅延クローズを予約しますが、対応する V2 アクティビティで解除されます。
6. 猶予期間中に対応する V2 アクティビティを受信すると、内部の `busy` に変換され、タイマーがキャンセルされてセッションは `attached` に戻ります。生の `session.status: busy` や従来の `message.*` イベントは Native アダプターの作業信号ではありません。
7. 猶予期間満了後、Guard でクローズが許可され、成功を確認できるとセッションは `reopenable` になります。残存 Pane の均等化も B05 の条件を満たす場合に試みます。同じ OpenCode 子セッションが後から対応する V2 アクティビティで作業を再開し、再び可視化されることがあります。
8. `session.deleted` は可視化を完全に終了させ、最終的に `closed` になります。

### アイドルクローズと同じセッションの後続作業

- アイドルクリーンアップは、管理対象のペインのみを閉じます。基盤となる OpenCode 子セッションには影響しません。
- アイドルクローズ実行中に作業信号（対応する V2 アクティビティを変換した内部 `busy`）を受信すると、`reopenRequested=true` が記録されます。クローズが完了すると、オーケストレーターはセッションを `reopenable` に遷移させ、同じ `sessionId` の再開スポーンを即座にキューに入れます。
- 再開スポーンは、クローズを処理したものと同じ `AsyncQueue` に追加されます。クローズタスクは再開タスクを待たず、自己デッドロックを起こすことなく、キューの順序によって後続の再開がクローズ確定後に実行されることが保証されます。
- アイドルクローズ実行中に後からアイドル信号を受信すると、`reopenRequested` はクリアされ、クローズは即時再開なしで `reopenable` に終了します。
- アイドルクローズ実行中に `session.deleted` を受信すると、クローズは永続的な削除クローズに昇格します。セッションは `reopenable` ではなく `closed` に終了します。

## 永続的な削除

`session.deleted` は不可逆な境界です。

- 登録済みのセッションは `closing` を経て最終状態 `closed` に移行します。
- `reopenable` なセッションも `closing` を経て `closed` に移行し、再開はできません。
- 所有権解決中に削除されたセッションはオーケストレーター破棄（`dispose()`）まで墓碑（tombstone）として保持され、解決完了時の登録やペイン生成を阻止し、遅延作業シグナルや重複 `session.created` による復活も完全に防ぎます。

## OMO との関係

このプラグインは、OMO のペイン可視化と同じユースケースを対象にしています: Herdr レイアウト内で複数のエージェントセッションを並行実行すること。OMO がディスパッチしたセッションは通常の OpenCode 子セッションとして現れるため、このプラグインと互換性があります。OMO への私的依存はありません。実行時にプラグインが消費するのは、公開されている OpenCode プラグインフックと公開 Herdr CLI のみです。
