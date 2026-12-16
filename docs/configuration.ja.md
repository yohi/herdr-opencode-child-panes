# 設定

[English version](../docs/configuration.md)

> [!NOTE]
> この文書は [English version](../docs/configuration.md) の日本語訳です。
> 内容に相違がある場合は、英語版を権威あるものとします。

> **V2は一般的な本番利用を承認されていません。** Issue #68の候補Branchでは、OpenCode `2.5.1`／Herdr `0.9.4`／Protocol `22`の固定Profileを`VERIFIED`／`APPROVED`としますが、`defaultEnabled: false`です。このPolicyは候補Branchだけにあり、`master`やリリース済み`2.2.0`には含まれず、Human Ownerの最終判断も未完了です。Runtime受入は**PARTIAL**です。Child Aの正常Idle Closeと容量解放はPASSですが、Child BのAttachとRoot／他Paneの保全はUNKNOWNです。明示選択した場合、通常製品の`./tui` Entryは猶予時間後に自動Idle Closeを実行します。本番承認ではありません。

Native TUIのライフサイクル設定は、Pluginの`cli.json` Optionsまたは環境変数から指定できます。`enabled`では、どちらか一方に明示的な無効化があれば、他方の有効化より優先されます。`maxPanes`の優先順位は通常どおり、有効なPlugin Option、環境変数、有効なデフォルト値の順です。不正な値は例外を投げずにフォールバックします。自動Profile選択には、前後に空白のない厳格なtrue相当環境値（`true`、`1`、`yes`）またはBoolean値の`enabled: true`による明示Opt-inが必要です。明示的な無効化があれば有効化しません。サーバープラグインエントリは退役しており、これらの設定を使用しません。Loaderの検証範囲、無効化・Rollback、実行時の前提条件については[getting-started.md](getting-started.md)を参照してください。

対応するPlugin固有Optionは`childPanes`の下に設定します。

```json
{
  "plugins": [
    {
      "package": "@yohi/herdr-opencode-child-panes",
      "options": {
        "childPanes": {
          "enabled": true,
          "maxPanes": 1
        }
      }
    }
  ]
}
```

## 必須の環境変数

| 変数 | 説明 |
| --- | --- |
| `HERDR_ENV` | Herdr環境を識別します。Herdrが管理対象ペイン内に設定します。 |
| `HERDR_PANE_ID` | このTUIをホストするHerdrペインIDです。Herdrが管理対象ペイン内に設定します。 |
| `HERDR_SESSION` | 名前付きHerdr Session ID（任意）。Herdr 0.9.4ではデフォルトセッション時に未設定となるため、内部識別子 `default` に正規化します。明示的な空文字・前後空白は拒否します。 |
| `HERDR_SOCKET_PATH` | Root所有権に必要なHerdr socket pathです。Herdrが設定します。 |

必須値が欠けている場合、Rootは初期化されません。Passive Childの初期化にはHerdr Workspace IDとTab IDも必要です。Herdr管理ペイン外でこれらの値を作らないでください。

## オプションの環境変数

| 変数 | デフォルト | 有効な値 | 説明 |
| --- | --- | --- | --- |
| `HERDR_CHILD_PANES` | `true` | `true`、`false`、`0`、`1`、`yes`、`no` | 有効化スイッチです。falseとパースされる値は、`options.childPanes.enabled: true`があってもRootを無効化します。既存Boolean Parserは前後空白を除去し、大文字小文字を区別しません。不正値・空値はデフォルトを使います。 |
| `HERDR_CHILD_PANES_MAX` | `4` | 正の整数 | 同時に管理する子ペインの最大数です。有効な`options.childPanes.maxPanes`、環境変数、デフォルト値の順に使用します。 |
| `HERDR_CHILD_PANES_IDLE_MS` | `10000` | 正の整数（ミリ秒） | 承認済みProfileでアイドルな子ペインを閉じるまでの猶予期間。このBranchで明示選択した2.5.1候補にも適用されます。 |
| `HERDR_CHILD_PANES_DIRECTION` | `auto` | `auto`、`right`、`down` | 後方互換性のためにパースされます。固定レイアウトでは最初の子を右方向に、追加の子を右カラム内で下方向に分割するため、この値はレイアウトに影響しません。 |
| `HERDR_CHILD_PANES_AUTH_PROFILE` | _(未設定)_ | カタログに登録された認証Profile ID | Native TUI専用です。有効な明示Profileは固定Catalog経路で選択します。不正・空・未承認・不一致の明示値は拒否し、自動選択へフォールバックしません。未設定の場合の自動選択には、`HERDR_CHILD_PANES=true`またはBoolean値の`options.childPanes.enabled: true`によるOpt-inが必要です。OpenCode 2.3.2の既存明示Profile経路は維持されます。Profile選択はRuntime認証やHerdr操作を許可するものではありません。設定値から承認されることはありません。 |
| `HERDR_CHILD_PANES_LIMITED_USE` | _(未設定)_ | `1`のみ | 以前の固定2.5.1限定利用経路の旧選択値です。このBranchの承認済み2.5.1候補では不要です。Catalog、認証、所有権、Executable Attestationは変更しません。 |
| `HERDR_CHILD_PANES_LAB_IDLE_CLOSE` | _(未設定)_ | `1`のみ | 配布対象外の隔離Runtime Lab Entry（`npm run build:lab`）専用です。通常製品の`./tui` Entryでは使用しません。製品のIdle Closeは選択Profileと`HERDR_CHILD_PANES_IDLE_MS`に従い、Closeは常にGuardの全検証を通ります。本番用ではありません。 |
| `HERDR_CHILD_PANES_DEBUG` | `false` | `true`、`false`、`0`、`1`、`yes`、`no` | 値が前後に空白のない`true`、`1`、`yes`（大文字小文字を区別しない）の場合だけ、固定分類のRuntime診断を有効化します。 |

## フォールバック動作

- 数値変数に対する非整数値は無視され、デフォルト値が使用されます。
- 整数設定の1未満の値は無視され、デフォルト値が使用されます。
- 認識されない真偽値文字列はデフォルト値にフォールバックします。
- 空の値は未設定として扱われ、デフォルト値にフォールバックします。

## セキュリティへの影響

- `HERDR_ENV` と `HERDR_PANE_ID` は、信頼できないソースではなく Herdr によって提供されなければなりません。
- Runtime診断は`HERDR_CHILD_PANES_DEBUG`を明示した場合だけ書き込みます。記録するのは固定Event／結果分類、一時的な数値相関値、経過時間、件数、真偽値です。Credential、Session ID、Pane ID、会話やToolの内容、任意Payload、例外文は記録しません。TUIのstdout／stderrにも出しません。
- JSONLは`$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl`に保存します。Directoryは`0700`、Fileは`0600`で作成し、所有者、権限、File形式、Symlinkの検査に失敗した場合は書き込みません。容量が1 MiBに達すると追記を停止します。再開するにはFileを削除してTUIを再起動してください。同じOSユーザーから読めるローカルFileであり、ローカルDiskを使用します。
- 診断Logだけを削除する場合は`rm -- "$HOME/.local/state/opencode-herdr-child-panes/diagnostics/runtime-diagnostics.jsonl"`を実行します。診断の後始末として親の所有権／Recovery state Directoryを削除しないでください。
- 2.5.1候補でも登録済みServiceの新しい認証証拠、正確なOpenCode／Herdr／Protocol一致、必須Credential、Root所有権再検証、対象Identity確認、Replay Protection、Child Executable Attestation、Guarded Rollbackを引き続き要求します。確認不能や失敗時はMutationを拒否します。
- Child実行環境がLinux `/proc/<pid>/environ`で同一OSユーザーから見えるCredential残余リスクは残ります。明示選択によって承認・低減されません。

## 設定例

```sh
export HERDR_CHILD_PANES=false
unset HERDR_CHILD_PANES_AUTH_PROFILE
```

機能を停止するには、`HERDR_CHILD_PANES=false`または`options.childPanes.enabled`をBoolean値の`false`にし、Root TUIを再起動します。どちらか一方の明示的な無効化が他方の有効化より優先されます。既存手順どおり`HERDR_CHILD_PANES_AUTH_PROFILE`（および設定済みの旧`HERDR_CHILD_PANES_LIMITED_USE`）も未設定にしてください。Opt-inが残っている場合、Profile未設定だけでは停止しません。Rollbackでは既存Child Paneを閉じません。所有権が独立して確認できるPane以外は手動で閉じないでください。未解決Recovery Markerを削除せず、無関係なSessionを終了しないでください。

## OpenCode 2.5.1候補の有効化（このBranchのみ）

Issue #68の候補Branchにある固定Policyは`VERIFIED`／`APPROVED`ですが、既定では無効です。このBranchは`master`でも公開Packageでもなく、Runtime受入はPARTIAL、Human Ownerの最終判断待ちです。リリース済み`2.2.0`には含まれません。本番へ配備しないでください。候補評価はLinux、同一ホスト・同一OSユーザー、登録済み認証Local Serviceに限定し、`MAX=1`を明示します。

```sh
export HERDR_CHILD_PANES=true
export HERDR_CHILD_PANES_MAX=1
```

代わりに、Native TUI PluginのEntryで`options.childPanes.enabled`を
`true`、`options.childPanes.maxPanes`を`1`に設定できます。Boolean値の
`enabled: true`はProfile環境変数を省略した自動選択のOpt-inになりますが、
環境変数またはOptionのいずれかに明示的な無効化があれば拒否されます。
Opt-in後はProfile未設定だけでは停止しません。設定OptionはProfileを
承認せず、Runtime認証確認やHerdr操作許可の代わりにもなりません。

TUIの`cli.json`にある`plugins`一覧でPackageのNative TUI Export (`./tui`)を登録します。退役済みServer Pluginには登録しないでください。Herdrは`HERDR_ENV`、`HERDR_PANE_ID`、`HERDR_SOCKET_PATH`を設定します。デフォルトSessionでは`HERDR_SESSION`が未設定でも正常です。条件はOpenCode `2.5.1`、Herdr `0.9.4`、Protocol `22`、Linux、同一ホスト・同一OSユーザー、必須Credentialを伴う認証済み登録ローカルServiceです。Profile変数を省略した場合は、一致する承認済みCatalog entryを新しい観測から選択します。観測が欠落、不完全、曖昧、または不一致の場合は処理を拒否します。

通常製品EntryではChild Pane生成、Attach、Status表示、Guarded Rollback、Session削除確認後のGuarded Closeに加えて、自動Idle Closeも有効です。猶予時間は`HERDR_CHILD_PANES_IDLE_MS`で設定します。今回の隔離試行ではChild Aの正常Idle Closeと容量解放を確認しましたが、Child BのAttachとRoot／他Paneの保全はUNKNOWNです。結果全体はPARTIALです。TUIはProfile、Herdr環境、Version・認証、所有権、管理開始の状態を非機密Toastで通知します。Toastがない場合はPlugin自体が未ロードの可能性もあります。

`defaultEnabled: false`は維持されています。自動Profile選択には`HERDR_CHILD_PANES=true`またはBoolean値の`options.childPanes.enabled: true`によるOpt-inが必要で、いずれかの明示的な無効化があれば拒否されます。既に読み込まれたReleaseは、更新済みPlugin artifactを読み込むまでこの動作に変わりません。`VERIFIED`／`APPROVED`はこの候補BranchのCatalog状態に限ります。Human Ownerの最終採用判断や本番配備の承認ではありません。Child BのAttachとRoot／他Paneの保全は未確認です。
