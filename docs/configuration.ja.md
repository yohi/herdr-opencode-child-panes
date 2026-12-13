# 設定

[English version](../docs/configuration.md)

> [!NOTE]
> この文書は [English version](../docs/configuration.md) の日本語訳です。
> 内容に相違がある場合は、英語版を権威あるものとします。

> **V2は本番利用できる状態ではありません。** 検証済みの基準はLinux上のOpenCode `2.3.2`／Herdr `0.9.4`、同一ホスト・同一OSユーザー・登録済みローカルServiceに限定されます。OpenCode `2.4.2`と`2.5.1`は独立Candidateとして`UNVERIFIED/NOT_APPROVED`であり、Child Attach・Heartbeat・Idle CloseのRuntime受入も未完了です。Candidate Aは`APPROVED`ですが`UNVERIFIED`のため、`HERDR_CHILD_PANES_AUTH_PROFILE`は未設定のままにしてください。TUIエントリを読み込むだけでは管理は有効になりません。

Native TUIのライフサイクル設定は環境変数から読み込まれます。不正な値は例外を投げずに文書化されたデフォルト値へフォールバックします。サーバープラグインエントリは退役しており、これらの設定を使用しません。Loaderの検証範囲、無効化・Rollback、実行時の前提条件については[getting-started.md](getting-started.md)を参照してください。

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
| `HERDR_CHILD_PANES` | `true` | `true`、`false`、`0`、`1`、`yes`、`no` | 追加のマスタースイッチです。falseとパースされる値でRootを無効化します。Fail-closedで無効にするには`false`にしますが、認証Profileを未設定にする代わりにはなりません。 |
| `HERDR_CHILD_PANES_MAX` | `4` | 正の整数 | 同時に管理する子ペインの最大数。 |
| `HERDR_CHILD_PANES_IDLE_MS` | `10000` | 正の整数（ミリ秒） | アイドルな子ペインを閉じるまでの猶予期間。 |
| `HERDR_CHILD_PANES_DIRECTION` | `auto` | `auto`、`right`、`down` | 後方互換性のためにパースされます。固定レイアウトでは最初の子を右方向に、追加の子を右カラム内で下方向に分割するため、この値はレイアウトに影響しません。 |
| `HERDR_CHILD_PANES_AUTH_PROFILE` | _(未設定)_ | カタログに登録された認証Profile ID | Native TUI専用の明示的Opt-inです。カタログで`VERIFIED`と`APPROVED`の両方が設定され、実行時にも一致する認証証拠が必要です。それ以外ではRootはOwnerを保持しLaunch Evidence要求に応答する場合がありますが、ペイン管理は開始しません。Candidate A（`candidate-a-local-service`）はOwner承認済みですが技術検証は`UNVERIFIED`のため、設定しても現在は有効になりません。正式なホスト受入は運用上必要ですが、実行時に確認されるフラグではありません。別のAttach経路へのFallbackはありません。 |
| `HERDR_CHILD_PANES_DEBUG` | `false` | `true`、`false`、`0`、`1`、`yes`、`no` | `true`、`1`、`yes` とパースされるとデバッグログを有効化します。 |

## フォールバック動作

- 数値変数に対する非整数値は無視され、デフォルト値が使用されます。
- 整数設定の1未満の値は無視され、デフォルト値が使用されます。
- 認識されない真偽値文字列はデフォルト値にフォールバックします。
- 空の値は未設定として扱われ、デフォルト値にフォールバックします。

## セキュリティへの影響

- `HERDR_ENV` と `HERDR_PANE_ID` は、信頼できないソースではなく Herdr によって提供されなければなりません。
- `HERDR_CHILD_PANES_DEBUG` を有効にすると詳細なログが出力される可能性があります。セッション ID やペイン内容が機密性を持つ環境では有効化しないでください。
- Candidate Aは公開Service APIから登録済みローカルサービスの認証情報を取得し、Passive Child TUIの起動環境に渡します。Herdrのargv、URL、Shell commandには渡しません。直近の隔離実証では、実行中環境から削除した後もLinux `/proc/<pid>/environ` でDummy値が確認され、過去のOpenCode log canary一致も未解決です。そのためCandidate Aは技術的に未検証で無効のままです。本番安全な認証境界とは主張しません。

## 設定例

```sh
export HERDR_CHILD_PANES=false
unset HERDR_CHILD_PANES_AUTH_PROFILE
```

これは安全に無効化する設定例です。Candidate Aの技術検証が完了し、正式なホスト受入が得られるまで、`HERDR_CHILD_PANES_AUTH_PROFILE`を設定しないでください。ホスト受入は運用上の前提条件であり、実行時に確認されるフラグではありません。npm／`opencode plugin add`によるV2 Loaderのインストールは未検証です。
