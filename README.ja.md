# herdr-opencode-child-panes

> **バージョン方針:** **v1.x**はV1サポートブランチで保守します。v2.x統合の検証済み基準はOpenCode **2.3.2**とHerdr **0.9.4**です。**2.4.2**と**2.5.1**は別Candidateとして未検証・未承認です。OpenCode 2.1.4以降の一般的な互換性は確認されていません。製品受入は未完了のため、本番環境を更新しないでください。[V2移行メモ](docs/migration-v2.md)を参照。

[English](README.md)

> [!IMPORTANT]
> **ペイン管理はNative TUIプラグインへ移行しました(本番利用できる状態ではありません)。** サーバープラグインのエントリ(`.`、`setupV2`)は**退役**しており、イベント購読・Herdr操作・ペインのAttachは行わず、移行を促す警告のみを出力します。パッケージにはTUIエントリ(`./tui`)がありますが、読み込むだけではペイン管理は有効になりません。Candidate Aの採用はOwner承認済みで、Catalogでは`VERIFIED`(2026-12-06のChild-flow証拠)かつ`defaultEnabled: false`として記録されています。管理は明示的Opt-inと一致する実行時認証証拠、さらに検証済みChild実行対象の選択が揃った場合にのみ開始し、実ホスト受入は未完了のため本番環境では使用しないでください。手順は[移行ガイド](docs/migration-v2.md#native-tui-plugin-opencode-232)を参照してください。以下のクイックスタート、インストール、機能、動作の仕組み、使い方、設定の各節は退役した動作を説明する歴史的な記録で、現在は無効です。現在のセットアップや使用手順として扱わないでください。

> [!NOTE]
> この文書は [English version](README.md) の日本語訳です。
> 内容に相違がある場合は、英語版を権威あるものとします。

[![CI](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/ci.yml/badge.svg)](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/ci.yml)
[![Release](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/release-control.yml/badge.svg)](https://github.com/yohi/herdr-opencode-child-panes/actions/workflows/release-control.yml)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

> **歴史的な概要（現在は無効）:** このパッケージは、[OpenCode](https://opencode.ai) の子セッション（サブエージェント）を [Herdr](https://github.com/herdrdev/herdr) のペインとして可視化するコンパニオンプラグインでした。

> Herdr ペイン内の OpenCode セッションがサブエージェントを起動すると、このプラグインは `session.created` から検出し、最初の実アクティビティを待って呼び出し元のペインを右に分割し、`opencode --server ... --session ...` で子セッションをアタッチしていました。追加の子ペインは右カラム内に積み重なっていました。アイドル時には子セッションを継続したままペインを閉じ、同じ子セッションが作業を再開すると新しいペインを作成していました。子セッションが削除されると、その可視化は完全に終了していました。

## クイックスタート（歴史的・無効）

### 要件

- Node.js 20 以降
- `PATH` 上に `herdr` があること
- このプラグインが消費するPromiseイベント購読を備えた OpenCode V2.1.4 以降（V1利用者はv1.x）
- このプラグインが、OpenCode ルートセッションをホストする Herdr ペイン内で実行されること

### インストール（歴史的・無効）

1. OpenCode エージェントを Herdr に登録します:

   ```sh
   herdr integration install opencode
   ```

2. プラグインをビルドし、OpenCode のプラグインディレクトリへ配置します:

   ```sh
   npm run build
   cp -r dist <opencode-plugins-dir>/herdr-opencode-child-panes
   ```

3. OpenCode を再起動します。次に Herdr ペイン内のルートセッションがサブエージェントを起動したとき、プラグインは子ペインを作成してアタッチします。

## 機能（歴史的・無効）

- OpenCode のイベントから子セッションを検出し、HTTP API 呼び出しは不要
- 呼び出し元のペインを分割し、`opencode --server ... --session ...` で子セッションをアタッチ
- 複数の子ペインを固定された右カラムレイアウトで積み重ねる
- アイドルな子ペインを自動的に閉じつつ、子セッションは継続
- 同じ子セッションが作業を再開したら、新しいペインを作成して再可視化
- 子セッションが削除されると可視化を完全に終了
- 設定可能な子ペインの最大数を順守する
- 失敗を隔離し、Herdr CLI のエラーが OpenCode をクラッシュさせない
- OMO がディスパッチしたセッションと互換があり、OMO への私的依存なし

## 動作の仕組み（歴史的・無効）

このプラグインは `@opencode/plugin` のPromiseイベント購読経由で OpenCode イベントを受け取り、薄いアダプタを通じて Herdr CLI を駆動します。子セッションの小さなレジストリを保持し、アクティビティ開始時にペインを分割し、アイドル時にペインを閉じ、同じ子セッションが再開した場合はペインを再作成します。モジュールマップ、制御フロー、設計不変条件については [docs/architecture.md](docs/architecture.md) を参照してください。

## 使い方（歴史的・無効）

プラグインをインストールしたら、Herdr ペイン内で通常通り OpenCode を使います。例えば、エージェントにサブエージェントをディスパッチするよう依頼します:

```text
Use a subagent to summarize README.md.
```

サブエージェントが起動すると、右側に新しいペインが表示され、V2.1.4以降では `opencode <directory> --server <server-url> --session <child-session-id>` を実行します。メインペインはフォーカスを維持します。サブエージェントがアイドルになると、そのペインは閉じられますが、セッション自体は継続します。同じサブエージェントが作業を再開すると、プラグインは同じセッションに新しいペインを作成します。サブエージェントが削除されると、可視化は完全に終了します。

## 設定（歴史的・無効）

設定は環境変数から読み込まれます。不正な値は例外を投げずにデフォルト値へフォールバックします。

| 変数 | デフォルト | 説明 |
| --- | --- | --- |
| `HERDR_ENV` | （未設定） | 必須。Herdr がペイン内に自動設定します。 |
| `HERDR_PANE_ID` | （未設定） | 必須。この OpenCode セッションをホストするペイン ID。Herdr が自動設定します。 |
| `HERDR_CHILD_PANES` | `true` | マスタースイッチ。`false`、`0`、`no` で無効化します。 |
| `HERDR_CHILD_PANES_MAX` | `4` | 同時に管理する子ペインの最大数。 |
| `HERDR_CHILD_PANES_IDLE_MS` | `10000` | アイドルな子ペインを閉じるまでの猶予期間（ミリ秒）。 |
| `HERDR_CHILD_PANES_DEBUG` | `false` | `true` にするとデバッグログを出力します。 |

環境変数の完全なリファレンスとフォールバック動作については [docs/configuration.md](docs/configuration.md) を参照してください。

## ドキュメント

| ドキュメント | 目的 |
| --- | --- |
| [README.ja.md](README.ja.md) | この README の日本語訳。 |
| [docs/getting-started.md](docs/getting-started.md) | 詳細なセットアップ、前提条件、初回実行の確認。 |
| [docs/architecture.md](docs/architecture.md) | 高レベルアーキテクチャ、モジュールマップ、制御フロー。 |
| [docs/configuration.md](docs/configuration.md) | 設定の完全なリファレンス。 |
| [docs/operations.md](docs/operations.md) | 運用マニュアル: アイドル動作、容量制限、失敗、トラブルシューティング。 |
| `SPEC.md` | 技術仕様（ライフサイクル、失敗のセマンティクス、不変条件）。 |
| `AGENTS.md` | このリポジトリで作業する AI エージェント向けのリポジトリ固有の指示。 |
| `CONTRIBUTING.md` | 開発セットアップ、コミット規約、 issue ガイドライン。 |
| `SECURITY.md` | サポート対象バージョンと脆弱性の報告方法。 |
| `CHANGELOG.md` | リリース履歴。release-please が管理します。 |

## 開発

```sh
npm install
npm run lint        # biome check
npm run typecheck   # tsc --noEmit
npm run test        # vitest run
npm run build       # tsup build to dist/
```

## ライセンス

[MIT](LICENSE)
