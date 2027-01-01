# Changelog

## [2.5.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v2.4.1...v2.5.0) (2027-01-01)


### Features

* Herdr 0.9.5への正式対応と互換性管理を改善 ([6dfb36e](https://github.com/yohi/herdr-opencode-child-panes/commit/6dfb36e0faf4bd5b4a130e48edf27ce9e3928026))
* Herdr 0.9.5正式対応と限定評価を記録 ([3f57cc3](https://github.com/yohi/herdr-opencode-child-panes/commit/3f57cc3870fb7a222978c1d06793cbfaaf2e899a))


### Bug Fixes

* Root preflightの遅延記録を待機 ([91c6259](https://github.com/yohi/herdr-opencode-child-panes/commit/91c62590bf42f07f59d3b2d109a050c0401b67ae))
* Root試行IDをpane起動コマンドで渡す ([ba00243](https://github.com/yohi/herdr-opencode-child-panes/commit/ba00243959170884d47b0554ac7bce43e870b3a1))
* Runtime Labテストのbuild依存を分離 ([9db9649](https://github.com/yohi/herdr-opencode-child-panes/commit/9db9649106f98c4b5760e4ba63b5c27ccae853d1))
* Runtime Lab評価と再試行条件を明確化 ([9f6cc51](https://github.com/yohi/herdr-opencode-child-panes/commit/9f6cc51f70052b13031f3323e6f9f3b1b417006f))

## [2.4.1](https://github.com/yohi/herdr-opencode-child-panes/compare/v2.4.0...v2.4.1) (2026-12-24)


### Bug Fixes

* idle前の子セッション登録待ちを保持 ([f6d6242](https://github.com/yohi/herdr-opencode-child-panes/commit/f6d62423c4e52cb291fae497acb5cff8cdcd2602))
* idle前の子セッション登録待ちを保持 ([04e9f08](https://github.com/yohi/herdr-opencode-child-panes/commit/04e9f08a95585b91ec05aac8cfd0a70ff7983d27))
* Sonarの重複分岐と複雑度を解消 ([8a84bce](https://github.com/yohi/herdr-opencode-child-panes/commit/8a84bce8042baaf5ac43850c42b0afd8975417db))
* Sonar品質ゲート違反を解消 ([d5b9423](https://github.com/yohi/herdr-opencode-child-panes/commit/d5b9423f5465534956b386a3e0301d89836096d7))
* レイアウト中の active 状態を反映 ([429b55a](https://github.com/yohi/herdr-opencode-child-panes/commit/429b55aa8607aa0b39c8c07d9f9feda95aa10ee3))
* レイアウト調整中の再開で遅延アイドルを解除 ([1dfbff8](https://github.com/yohi/herdr-opencode-child-panes/commit/1dfbff8e9db7f35af0244396e7582197181c3f5b))
* 登録待ち中の再稼働で保留idleを解除する ([3226f89](https://github.com/yohi/herdr-opencode-child-panes/commit/3226f89d523f4c18802e3c022187ba3206f01397))

## [2.4.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v2.3.0...v2.4.0) (2026-12-16)


### Features

* support automatic auth profile and plugin options ([e068425](https://github.com/yohi/herdr-opencode-child-panes/commit/e068425c5d5601cb0e53a04bf814572e0466cd00))
* 子ペイン設定と認証プロファイル自動選択を追加 ([f99a675](https://github.com/yohi/herdr-opencode-child-panes/commit/f99a6750777c6705a3eda033e674dde8ce5b6483))


### Bug Fixes

* 明示的な無効化を優先 ([86e3589](https://github.com/yohi/herdr-opencode-child-panes/commit/86e358908170c571a3fe656ca3b6eb86374fd6c5))

## [2.3.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v2.2.0...v2.3.0) (2026-12-15)


### Features

* Childライフサイクル診断を追加 ([9abdf36](https://github.com/yohi/herdr-opencode-child-panes/commit/9abdf36a20badcd2e52464ba79b6d48a41072b8e))
* OpenCode 2.5.1限定利用を追加 ([79ed8d4](https://github.com/yohi/herdr-opencode-child-panes/commit/79ed8d492bab928653e4dc132a56736819a5103d))
* OpenCode 2.5.1限定利用を追加 ([d0ab661](https://github.com/yohi/herdr-opencode-child-panes/commit/d0ab66156afc9cf77f0db9ffc0e29766468387a9))
* Runtime LabのRoot・Child起動を分離 ([864c31e](https://github.com/yohi/herdr-opencode-child-panes/commit/864c31e610595d7adcad2a84a6d8aa5687f9d0fd))
* Runtime LabのRoot・Child起動経路を分離 ([ea3550c](https://github.com/yohi/herdr-opencode-child-panes/commit/ea3550c1a4dcdea7ef486519b9a949bcd659d41a))
* ランタイム診断をInstance単位で分離 ([697fcdb](https://github.com/yohi/herdr-opencode-child-panes/commit/697fcdb0b22b91a3c43c6d3d6a1f50ad0ac27c1d))
* 固定カテゴリRuntime診断の追加 ([81b55e5](https://github.com/yohi/herdr-opencode-child-panes/commit/81b55e57b07e7c2b9072e5ee7c7bbb844407ea5c)), closes [#68](https://github.com/yohi/herdr-opencode-child-panes/issues/68)
* 隔離LabでのIdle Closeと容量回復を検証可能にする ([859d436](https://github.com/yohi/herdr-opencode-child-panes/commit/859d436ece69b5d5eb681a1d4f227854dd0e1957))
* 隔離LabでのIdle Closeと容量回復を検証可能にする ([328834b](https://github.com/yohi/herdr-opencode-child-panes/commit/328834bdbf52f81c9460d47790980258f53af3e1))


### Bug Fixes

* AuthRequest captureでlimitedUseOptInが破棄される不具合を修正 ([39fe975](https://github.com/yohi/herdr-opencode-child-panes/commit/39fe975a0a230386737bbd1d4c060a6a2d4eed7a)), closes [#68](https://github.com/yohi/herdr-opencode-child-panes/issues/68)
* CI失敗原因を修正 ([4b2ad06](https://github.com/yohi/herdr-opencode-child-panes/commit/4b2ad061b8d5f871c803512bc76bc56eab6db9f3))
* Dummy ProviderのChild判定を修正 ([23ad0f2](https://github.com/yohi/herdr-opencode-child-panes/commit/23ad0f2c2a86d5fe51dd24a9af9143189c5e4699))
* isolate lab-only idle close from production entrypoint ([4ebfb9d](https://github.com/yohi/herdr-opencode-child-panes/commit/4ebfb9d48807f625757ddc51c097a6afd326d857))
* Runtime Lab smokeのRoot選択を初期Paneに限定する ([e0a5b5e](https://github.com/yohi/herdr-opencode-child-panes/commit/e0a5b5e263c1bf0cf1719d2c44fb9b72341b935a))
* Runtime Labの権限と解析を堅牢化 ([34c2961](https://github.com/yohi/herdr-opencode-child-panes/commit/34c296181c87944880f978be97c655953771133a))
* Runtime診断とLab ID検証の安全性を改善 ([8fac8bc](https://github.com/yohi/herdr-opencode-child-panes/commit/8fac8bccb92d35f5611434d4ddc77ec7c0ffa060))
* Startup Authority記録コマンドとDispatchコマンドの不一致を解消 ([2b7f6e6](https://github.com/yohi/herdr-opencode-child-panes/commit/2b7f6e6760e62875343eba45e1325f07e0cdaed7)), closes [#68](https://github.com/yohi/herdr-opencode-child-panes/issues/68)

## [2.2.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v2.1.0...v2.2.0) (2026-12-13)


### Features

* OpenCode 2.5.1 Candidate検証を追加 ([7b59958](https://github.com/yohi/herdr-opencode-child-panes/commit/7b59958d5b490fae3cdca2b5a5ce098ab2369c76))
* OpenCode 2.5.1 Candidate検証を追加 ([66e5760](https://github.com/yohi/herdr-opencode-child-panes/commit/66e57602e101105a1a69f0ff9671293994ce7c90))
* prepare guarded OpenCode 2.4.2 compatibility candidate and host probe ([e37d1f6](https://github.com/yohi/herdr-opencode-child-panes/commit/e37d1f668442726ba4a4796a8c03a74d9b657907))
* prepare OpenCode 2.4.2 compatibility without weakening authentication ([e627d8e](https://github.com/yohi/herdr-opencode-child-panes/commit/e627d8e0a403cdd126a6a546f86d3ead343f93fb))


### Bug Fixes

* CI依存固定とCandidateポリシー重複を是正 ([05e004c](https://github.com/yohi/herdr-opencode-child-panes/commit/05e004cc2f1f179577de466c168687c7734a7675))
* recognize Herdr default session without synthesizing environment identity ([2f891b2](https://github.com/yohi/herdr-opencode-child-panes/commit/2f891b24d3f6906376c2dfab4940e84cd5c3898f))
* 子Paneへランタイム環境を限定伝搬 ([1b3367a](https://github.com/yohi/herdr-opencode-child-panes/commit/1b3367a6c4cf05ff8767b7487d9f771b7d08a87b))

## [2.1.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v2.0.0...v2.1.0) (2026-12-06)


### Features

* Child帰属証拠と一回限り起動権限を追加 ([fcfde72](https://github.com/yohi/herdr-opencode-child-panes/commit/fcfde72d807978d6a7478e45b03ac43b3a6901f8))
* establish OpenCode 2.3.2 TUI plugin contract ([774d0b7](https://github.com/yohi/herdr-opencode-child-panes/commit/774d0b743001d65053ecd0d100f349a5e66195da))
* Herdr操作の対象別権限を検証 ([5fee922](https://github.com/yohi/herdr-opencode-child-panes/commit/5fee922e66ed6b78aac30d9da60a14ba5858ce04))
* Herdr操作結果を型付きで分類 ([ab4e7bf](https://github.com/yohi/herdr-opencode-child-panes/commit/ab4e7bf06157bc1f5341527e3f1698d96066f22f))
* implement guarded credential transport and native child pane integration for OpenCode 2.3.2 ([7f6eaa9](https://github.com/yohi/herdr-opencode-child-panes/commit/7f6eaa9fe2a7ce7915e5e41b9d4341c6f1e59136))
* implement passive existing-session attach for OpenCode 2.3.2 ([8e95bb5](https://github.com/yohi/herdr-opencode-child-panes/commit/8e95bb50c02561e4777514f0ab55b2f320a482fc))
* Launcher専用の起動消費記録を分離 ([2a44b27](https://github.com/yohi/herdr-opencode-child-panes/commit/2a44b274b68703b24fedffec8a22990a0e24e2bd))
* Native TUI entryにRoot・Passive Childの初期化とLifecycleを接続 ([f087af8](https://github.com/yohi/herdr-opencode-child-panes/commit/f087af86e3aa60536c86a26affacdc152ce752bb))
* Native TUIのstartManagementにGuard経由のPane Orchestratorを接続 ([df62214](https://github.com/yohi/herdr-opencode-child-panes/commit/df62214518ed25e70cf71ace2308027cbb344060))
* OpenCode 2.3.2 互換性 Task 0 証跡と Task 1 TUI 契約 ([07747a7](https://github.com/yohi/herdr-opencode-child-panes/commit/07747a76cfe3cf40794cc0e2d07bc4ea7d9c91a5))
* Passive TUIを既存Sessionに限定接続 ([fbd22c4](https://github.com/yohi/herdr-opencode-child-panes/commit/fbd22c40eb9abadf19e469c5ec60f97e27b4cbdb))
* Passive子TUIの管理開始を拒否 ([df260c2](https://github.com/yohi/herdr-opencode-child-panes/commit/df260c293208202daec24aa26eb28a29d7926b18))
* Passive対象の受け渡しと再消費を保護 ([f7f0f9b](https://github.com/yohi/herdr-opencode-child-panes/commit/f7f0f9bb452ef6f163516d12089d3ba36bb4b66c))
* record Candidate A approval and gate releases by artifact hash ([16d5e15](https://github.com/yohi/herdr-opencode-child-panes/commit/16d5e1574e4f3c1de94bab8f71c3ab80ecc005eb))
* Root Evidence BridgeとCandidate A Child Launcherの接続 ([4b3033c](https://github.com/yohi/herdr-opencode-child-panes/commit/4b3033cde2a888dd0533a68b7f73203fe1aae295))
* Root側の認証観測を公開APIで実装しGuardへ接続 ([0494da5](https://github.com/yohi/herdr-opencode-child-panes/commit/0494da5233472ef399777096db057b2a7a9b8c4c))
* Root観測と所有権の検証を強化 ([296826c](https://github.com/yohi/herdr-opencode-child-panes/commit/296826c3dedc5fe798d9971031aa232816e4e027))
* 復旧マーカーの排他と安全な終了処理を追加 ([c6604da](https://github.com/yohi/herdr-opencode-child-panes/commit/c6604da0120e986fed586e06266a6e5e4c62c1d8))
* 所有権の基礎部品を追加 ([546d48d](https://github.com/yohi/herdr-opencode-child-panes/commit/546d48df16163aaebdaa9a8479a8e4da127eefa6))
* 認証プロファイル別に起動を制限 ([3ddccce](https://github.com/yohi/herdr-opencode-child-panes/commit/3ddcccecb4585cd9d4c942fa8cc9124238532e3e))


### Bug Fixes

* Child接続後に認証環境変数を削除 ([9443e5a](https://github.com/yohi/herdr-opencode-child-panes/commit/9443e5af3157f56c057f6d6ee3d4ed0ac2972ba6))
* Child接続後に認証環境変数を削除 ([0ea2e9e](https://github.com/yohi/herdr-opencode-child-panes/commit/0ea2e9e8a011bd24d3492f36174cf0d31c964621))
* drain pane orchestration before root shutdown ([9a4c867](https://github.com/yohi/herdr-opencode-child-panes/commit/9a4c8679f3c77e8af4bf8aee350ffcf3e3c4e1ef))
* engines.nodeを20.8.0以上に引き上げてabstract socket回帰を回避 ([01dad9d](https://github.com/yohi/herdr-opencode-child-panes/commit/01dad9d0bdc9efb8923a487d49686f4d5e980c1c))
* GitHubリリースイベントを承認検証へ連携 ([cac71a4](https://github.com/yohi/herdr-opencode-child-panes/commit/cac71a40c4c43ad25ce5090506626ec42ce05446))
* Node 20のテスト依存関係を整合 ([936fb20](https://github.com/yohi/herdr-opencode-child-panes/commit/936fb20967403defba234afe345d536c1e77e4d1))
* OpenCode 読み取りに中断期限を設ける ([89e77d0](https://github.com/yohi/herdr-opencode-child-panes/commit/89e77d0ab42d5acf3b6eda7a725b34c4d34c8e9d))
* passive attach のレビュー指摘を修正 ([2b05e2d](https://github.com/yohi/herdr-opencode-child-panes/commit/2b05e2dff5309a0423aa0a3f52154921020b2b43))
* preserve Herdr errors and canonicalize server identity ([7e53ebd](https://github.com/yohi/herdr-opencode-child-panes/commit/7e53ebd8f8f671f9716a5f4bf139f1a9e0fbd647))
* restore V2 terminal close and guarded child-column balancing ([#60](https://github.com/yohi/herdr-opencode-child-panes/issues/60)) ([1a2f623](https://github.com/yohi/herdr-opencode-child-panes/commit/1a2f6237cfdcb365fe8b82a71370e2f7a6307d9b))
* Root起動証跡の失敗と退役競合を拒否する ([d457c37](https://github.com/yohi/herdr-opencode-child-panes/commit/d457c37a6a72874c671924b6e7790d04b378af4b))
* route pulse確認で削除テストの競合を解消 ([1ac2683](https://github.com/yohi/herdr-opencode-child-panes/commit/1ac268345be8c2cd25b21b9f619475d75404aa2a))
* SonarCloudの新規コード指摘を解消 ([bd59bfe](https://github.com/yohi/herdr-opencode-child-panes/commit/bd59bfe6f7c322efc3ba534cfdd7be676b2dca75))
* timeout子孫プロセスとTUI監視tickを制御する ([2716c3d](https://github.com/yohi/herdr-opencode-child-panes/commit/2716c3d291105391eb20721b47896b5d25a80818))
* V2 terminal close and guarded child-column balancing ([eeb7957](https://github.com/yohi/herdr-opencode-child-panes/commit/eeb79571150e6622455ecfb9bc94d6af24152640))
* タイムアウトしたコマンドを確実にsettleする ([c489302](https://github.com/yohi/herdr-opencode-child-panes/commit/c48930252e1b684388818ee03c7d4b11253e3745))
* タイムアウト後の正常終了を拒否 ([0b8a9a6](https://github.com/yohi/herdr-opencode-child-panes/commit/0b8a9a6b2e49794acc68a0551e8adce974935b6b))
* マーカー作成直後にdirtyを記録して書き込み失敗時にretainedを返す ([ac04a8b](https://github.com/yohi/herdr-opencode-child-panes/commit/ac04a8b27525ae7dbe9f51e2db4cd972ee30d338))
* リリース承認を成果物のSHA-256に拘束 ([0d9b048](https://github.com/yohi/herdr-opencode-child-panes/commit/0d9b048987e5dad26d18ae806b60dcccb41fd168))
* 削除ペインのroute再確認を期限内に制限 ([4c347f4](https://github.com/yohi/herdr-opencode-child-panes/commit/4c347f48dec557193c12fb0e5c9b0e8a6154ea7f))
* 削除中の親から子ペインを起動しない ([a25590d](https://github.com/yohi/herdr-opencode-child-panes/commit/a25590d3c0eed73c4aaa2659ee3eb3696052b5a6))
* 削除済みセッションのペイン閉鎖で最新ルートを確認 ([24086ba](https://github.com/yohi/herdr-opencode-child-panes/commit/24086bac4435eb06594aa22f5ed88041dfb58dc5))
* 削除済みペインの誤クローズを防止 ([ffaa523](https://github.com/yohi/herdr-opencode-child-panes/commit/ffaa5232adeef62a604c10b5a4a375ecddcda1bd))
* 削除済み子セッションのペインを安全に閉じる ([f26840d](https://github.com/yohi/herdr-opencode-child-panes/commit/f26840de578dee2d87b4146674a34a8bfe859b3e))
* 子ペイン終了と起動競合を保護する ([9d5fbf1](https://github.com/yohi/herdr-opencode-child-panes/commit/9d5fbf133decac8cc109add5432811cd51abae57))
* 実行対象解決後のplan返却前にRoot起動証拠を再検証して失効・期限切れを拒否 ([0d986e8](https://github.com/yohi/herdr-opencode-child-panes/commit/0d986e800310966272fc8792d2be2941dc28cdcf))
* 実行画像を確認できないChildを終了 ([301a59d](https://github.com/yohi/herdr-opencode-child-panes/commit/301a59d198feca68fc5cfbc035c43190d976e539))
* 対象guardedクライアントで要求複製と送信直前の期限再検査を強化 ([d15f702](https://github.com/yohi/herdr-opencode-child-panes/commit/d15f7022ae1bc4ae031c109ad2b084f4e0bf586c))
* 復旧スコープを正準化して異常終了後のMarker回避を排除 ([c7f605e](https://github.com/yohi/herdr-opencode-child-panes/commit/c7f605edf4ee5dbe67406238c4ade107a759d150))
* 承認済み4件の安全性是正 ([9cb69a7](https://github.com/yohi/herdr-opencode-child-panes/commit/9cb69a78d5c9832cd818ac814b61b5fd18065bc8))
* 操作後の所有権を最終確認 ([ec6d4d9](https://github.com/yohi/herdr-opencode-child-panes/commit/ec6d4d9ea88b4288a02ebc5449510504f3cbef7f))
* 旧setup引数互換とテスト境界を強化する ([ea787b1](https://github.com/yohi/herdr-opencode-child-panes/commit/ea787b1c9af2e03f60f193cfb08a2d493d4d9552))
* 旧参照の公開経路から保護Workflowを分離 ([da427a1](https://github.com/yohi/herdr-opencode-child-panes/commit/da427a1eaebacd708bd867ebcdb6c7764de85952))
* 未確認ペインのロールバックを許可 ([a91e644](https://github.com/yohi/herdr-opencode-child-panes/commit/a91e644c08d5e6a09c6492e089a3806772a93628))
* 未確認ペインの閉鎖権限を固定 ([8e52290](https://github.com/yohi/herdr-opencode-child-panes/commit/8e52290939698122f2066cc6d2e33c8796757308))
* 認証済みServiceのkernel画像からChild実行対象を選択・検証する ([221e81c](https://github.com/yohi/herdr-opencode-child-panes/commit/221e81c42fbd27ab2cfe709b3094a12bfa0c2fb3))
* 適用済みcloseの事後証拠再検証を除外して誤UNKNOWN・誤隔離を防ぐ ([2a95de1](https://github.com/yohi/herdr-opencode-child-panes/commit/2a95de1e7cb06450d169bf168c46b40792d53178))

## [2.0.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v1.1.0...v2.0.0) (2026-10-29)


### ⚠ BREAKING CHANGES

* start OpenCode V2.1.4 major-version migration on isolated branch

### Features

* start OpenCode V2.1.4 major-version migration on isolated branch ([902a789](https://github.com/yohi/herdr-opencode-child-panes/commit/902a789a33c36210788e9054d09bd3c33aa4ab75))


### Bug Fixes

* **v2:** require the expected child session attribution before accepting pane attach ([1149fe3](https://github.com/yohi/herdr-opencode-child-panes/commit/1149fe30f9cd01401a0c126b27d25351f14e4dd1))
* V2起動例と相対パスを修正 ([f476721](https://github.com/yohi/herdr-opencode-child-panes/commit/f476721e3cfb3ab923961f219f23c135c1157f51))

## [1.1.0](https://github.com/yohi/herdr-opencode-child-panes/compare/v1.0.1...v1.1.0) (2026-09-30)


### Features

* add reopenable child session lifecycle ([ca8fbb8](https://github.com/yohi/herdr-opencode-child-panes/commit/ca8fbb841021eda9c7b86d5f4169303cb074c555))
* idle close後の子セッション再開を実装 ([66287fb](https://github.com/yohi/herdr-opencode-child-panes/commit/66287fb6a3df2283961b5fcd0dfc927843a9c030))
* keep reopen capacity shortages retryable ([341f1ff](https://github.com/yohi/herdr-opencode-child-panes/commit/341f1ffc25e3a1ad792337063475736643ba12c5))
* route reopen work signals by lifecycle state ([f80eb02](https://github.com/yohi/herdr-opencode-child-panes/commit/f80eb022d6ae2f285cd9d1727400bb73a6cd0ae3))
* アイドル終了中の子セッション再開を処理 ([0dc0a63](https://github.com/yohi/herdr-opencode-child-panes/commit/0dc0a63499ccdbe6fd676b663bb5689671284786))
* 子セッションの再開可能なライフサイクルを追加 ([cc4e027](https://github.com/yohi/herdr-opencode-child-panes/commit/cc4e0279772a132cc336381ad3c483980815cd4f))

## [1.0.1](https://github.com/yohi/herdr-opencode-child-panes/compare/v1.0.0...v1.0.1) (2026-09-17)


### Bug Fixes

* fix release-publish lint failure ([9651fa5](https://github.com/yohi/herdr-opencode-child-panes/commit/9651fa5e9e4ca0aa51e9d8c279e08fc918252bc9))
* fix release-publish lint failure ([82c67a6](https://github.com/yohi/herdr-opencode-child-panes/commit/82c67a6752edaa38a53cb882c32b2166388e451f))

## 1.0.0 (2026-09-17)


### Features

* **attach:** safely build opencode attach command and harden credential handling ([#7](https://github.com/yohi/herdr-opencode-child-panes/issues/7), [#11](https://github.com/yohi/herdr-opencode-child-panes/issues/11)) ([22a52b8](https://github.com/yohi/herdr-opencode-child-panes/commit/22a52b8f7e24bf3b20713db27f2641fccc833328))
* **attach:** safely build opencode attach command and harden credential handling ([#7](https://github.com/yohi/herdr-opencode-child-panes/issues/7), [#11](https://github.com/yohi/herdr-opencode-child-panes/issues/11)) ([2a240cc](https://github.com/yohi/herdr-opencode-child-panes/commit/2a240cc717060e0085e3d7be29eed39df128fdfc))
* **capacity:** enforce child pane capacity limit on serialized spawn path ([#10](https://github.com/yohi/herdr-opencode-child-panes/issues/10)) ([54f45c1](https://github.com/yohi/herdr-opencode-child-panes/commit/54f45c1e828512a035a11d16b12da860a17f87c9))
* **capacity:** enforce child pane capacity limit on serialized spawn path ([#10](https://github.com/yohi/herdr-opencode-child-panes/issues/10)) ([bf0285e](https://github.com/yohi/herdr-opencode-child-panes/commit/bf0285edd688ee46ad6b986f75a5df99e12ecb59))
* **child-session:** implement child session registry and lifecycle state machine ([#5](https://github.com/yohi/herdr-opencode-child-panes/issues/5)) ([3f7333c](https://github.com/yohi/herdr-opencode-child-panes/commit/3f7333c6705b1d9e242a3099373c360f2fe59270))
* **child-session:** implement child session registry and lifecycle state machine ([#5](https://github.com/yohi/herdr-opencode-child-panes/issues/5)) ([d1c2f81](https://github.com/yohi/herdr-opencode-child-panes/commit/d1c2f810edab0e93333710165c6f717fa6751010))
* **cleanup:** implement stable idle pane cleanup and retry limit ([#8](https://github.com/yohi/herdr-opencode-child-panes/issues/8)) ([3c87bb0](https://github.com/yohi/herdr-opencode-child-panes/commit/3c87bb051969167bf8ff466ad1a9b953f72fd05a))
* **cleanup:** implement stable idle pane cleanup and retry limit ([#8](https://github.com/yohi/herdr-opencode-child-panes/issues/8)) ([22fb6a3](https://github.com/yohi/herdr-opencode-child-panes/commit/22fb6a31f1a1e37c9f4a503a81dc620e0f67b73b))
* add GitHub Packages release automation ([a0dabd2](https://github.com/yohi/herdr-opencode-child-panes/commit/a0dabd28d336e8150bb6d17374b7164ec27b4846))
* add GitHub Packages release automation ([bf56c2b](https://github.com/yohi/herdr-opencode-child-panes/commit/bf56c2bcb8a4984d0c06e78249141524184f2edb))
* add Herdr CLI adapter ([0d27a0d](https://github.com/yohi/herdr-opencode-child-panes/commit/0d27a0d61d92acbab34b9cdafcc5280c2666deb9))
* add Herdr CLI adapter ([cecb70d](https://github.com/yohi/herdr-opencode-child-panes/commit/cecb70df32e894fe2a6940b0cb856db7bd284ba6)), closes [#2](https://github.com/yohi/herdr-opencode-child-panes/issues/2)
* add resolver for root OpenCode session from Herdr pane ([654d108](https://github.com/yohi/herdr-opencode-child-panes/commit/654d1089f59fc3df8dde3d065dbc5337f34389af))
* add resolver for current root OpenCode session from Herdr pane ([351f8db](https://github.com/yohi/herdr-opencode-child-panes/commit/351f8dbd244031cfa93977ece9a57e2d7361aa35))
* **layout:** implement focus-preserving split and direction decision policy ([#6](https://github.com/yohi/herdr-opencode-child-panes/issues/6)) ([c56bb2c](https://github.com/yohi/herdr-opencode-child-panes/commit/c56bb2c93900450081c0a8b88e74b2bd7d4b000d))
* **layout:** implement focus-preserving split and direction decision policy ([#6](https://github.com/yohi/herdr-opencode-child-panes/issues/6)) ([15a3bf3](https://github.com/yohi/herdr-opencode-child-panes/commit/15a3bf3bbd5f8f3035a1f95bb3942c8bc900cd86))
* add foundation for OpenCode child session companion plugin ([5fb917c](https://github.com/yohi/herdr-opencode-child-panes/commit/5fb917c4061c9b23a52f7a5077ed57d6f2961817))
* add foundation for OpenCode child session companion plugin ([b19628f](https://github.com/yohi/herdr-opencode-child-panes/commit/b19628f79d496a2d5a873de9b6b056e8571ad2dc))
* **ownership:** implement child session ownership and hierarchy tracking ([#4](https://github.com/yohi/herdr-opencode-child-panes/issues/4)) ([7be567a](https://github.com/yohi/herdr-opencode-child-panes/commit/7be567a2cb5266890212f6cfd1a13839edefa4d0))
* **ownership:** implement child session ownership and hierarchy tracking ([#4](https://github.com/yohi/herdr-opencode-child-panes/issues/4)) ([60e5916](https://github.com/yohi/herdr-opencode-child-panes/commit/60e5916138fd1e57a693994014b03bef21577b0c))
* add agent_session field to PaneInfo schema ([9370521](https://github.com/yohi/herdr-opencode-child-panes/commit/9370521ddf85ea4af3663180fce0bea202e9c396))
* **queue:** serialize pane splits and closes and isolate errors ([#9](https://github.com/yohi/herdr-opencode-child-panes/issues/9)) ([a5bc6ee](https://github.com/yohi/herdr-opencode-child-panes/commit/a5bc6ee907449b2d3d46fb91049ca1b960199a23))
* **queue:** serialize pane splits and closes and isolate errors ([#9](https://github.com/yohi/herdr-opencode-child-panes/issues/9)) ([080bff4](https://github.com/yohi/herdr-opencode-child-panes/commit/080bff4da13c986edbe736f64c61acd2fdda1d54))
* **visualize:** implement activity-driven child pane split and attach ([#6](https://github.com/yohi/herdr-opencode-child-panes/issues/6), [#7](https://github.com/yohi/herdr-opencode-child-panes/issues/7)) ([f06f349](https://github.com/yohi/herdr-opencode-child-panes/commit/f06f3494bae9262bf0680de637f2a9a42088cdb3))
* **visualize:** implement activity-driven child pane split and attach ([#6](https://github.com/yohi/herdr-opencode-child-panes/issues/6), [#7](https://github.com/yohi/herdr-opencode-child-panes/issues/7)) ([6d3d95f](https://github.com/yohi/herdr-opencode-child-panes/commit/6d3d95f29620afc2847abc7dd1500699cc041cea))
* improve pane lifecycle reliability ([#8](https://github.com/yohi/herdr-opencode-child-panes/issues/8), [#9](https://github.com/yohi/herdr-opencode-child-panes/issues/9), [#10](https://github.com/yohi/herdr-opencode-child-panes/issues/10)) ([9742916](https://github.com/yohi/herdr-opencode-child-panes/commit/9742916ff3917f09a91879a7e69d181156e4a08e))
* implement child session ownership and lifecycle core ([#4](https://github.com/yohi/herdr-opencode-child-panes/issues/4), [#5](https://github.com/yohi/herdr-opencode-child-panes/issues/5)) ([225606a](https://github.com/yohi/herdr-opencode-child-panes/commit/225606ad233196f6b9a0e95202a7225bc0e6c57f))
* implement child pane visualization ([#6](https://github.com/yohi/herdr-opencode-child-panes/issues/6), [#7](https://github.com/yohi/herdr-opencode-child-panes/issues/7), [#11](https://github.com/yohi/herdr-opencode-child-panes/issues/11)) ([637d784](https://github.com/yohi/herdr-opencode-child-panes/commit/637d784b80a2efa3b49c8a7f54228ed65f975137))
* implement fixed layout for child panes ([b571e25](https://github.com/yohi/herdr-opencode-child-panes/commit/b571e2558aa4710e5297e2976beacad33d447a37))


### Bug Fixes

* correctly display command name for two-element argv ([18ec129](https://github.com/yohi/herdr-opencode-child-panes/commit/18ec129384a0090a08d2ec3c8a1d346ebd75ac74))
* **child-session:** fix event state transitions and ownership determination ([85c4caa](https://github.com/yohi/herdr-opencode-child-panes/commit/85c4caad3f2d544b6dd1e66a22c783fac0f2af70))
* **ci:** disable dependency install script for Sonar ([797c0a4](https://github.com/yohi/herdr-opencode-child-panes/commit/797c0a48b8e5a189ba691f907b04010a7a871705))
* **events:** resolve direct form of message.part.delta ([4c87f07](https://github.com/yohi/herdr-opencode-child-panes/commit/4c87f074d64e120b4df26d0708a7c5e7d0c4530e))
* improve Herdr CLI response handling and type definitions ([892804f](https://github.com/yohi/herdr-opencode-child-panes/commit/892804f4b5b9dc52f4f16cb84ec65f30ac63d42c))
* auto-close child panes on idle status ([4a26cf3](https://github.com/yohi/herdr-opencode-child-panes/commit/4a26cf3ce10d3881db7df49f26ee2ae958b081a5))
* change OpenCode log destination to server logs ([3a94577](https://github.com/yohi/herdr-opencode-child-panes/commit/3a94577d37bd4fc5026de7e61c517a5da8b81eb9))
* change OpenCode log destination to server logs ([10b32af](https://github.com/yohi/herdr-opencode-child-panes/commit/10b32afd9d0b3c2f0657517885c0ac3fb0f77ac0))
* address Sonar safety and readability findings ([d009830](https://github.com/yohi/herdr-opencode-child-panes/commit/d009830b55824759dd556969edd48616ce556d44))
* restrict activation log URL output to origin ([d1d1317](https://github.com/yohi/herdr-opencode-child-panes/commit/d1d13173840c049e737a22024f923f3635b92b40))
* clear old handle when replacing timer ([311b6e5](https://github.com/yohi/herdr-opencode-child-panes/commit/311b6e555b1c9dba5539f31debabb1e3238c4069))
* fix release workflow publish integration and tag handling ([2e5ab15](https://github.com/yohi/herdr-opencode-child-panes/commit/2e5ab15ca284da477597d284f12d0dbfeb80db31))
* prevent script execution during release dependency install ([0d5c6e0](https://github.com/yohi/herdr-opencode-child-panes/commit/0d5c6e0f0d51e2cd537d13219a3baffe8f67df9e))
* make release publishing retryable ([36061c4](https://github.com/yohi/herdr-opencode-child-panes/commit/36061c47333904e4819cd2c397e52939d347c86b))
* fix release publish procedure and authentication configuration ([b88f939](https://github.com/yohi/herdr-opencode-child-panes/commit/b88f939b32b94c144372264f415d94c5a09424e9))
* strengthen logger exception handling and defensiveness ([07b2791](https://github.com/yohi/herdr-opencode-child-panes/commit/07b27919cb0b06095b55bf03cdd18dd59888e073))
* correctly display command name in logs ([edd5811](https://github.com/yohi/herdr-opencode-child-panes/commit/edd5811a342453022f8e3f1bfe988cd454dba88a))
* reinforce log failure and debug URL safety ([0bec464](https://github.com/yohi/herdr-opencode-child-panes/commit/0bec464785a18aa0b30c8587d7695a866fee5eff))
* make publish process idempotent ([7f2160d](https://github.com/yohi/herdr-opencode-child-panes/commit/7f2160d623bb410e898e4a134020d059c0517de5))
* prevent pending spawn replay for already-deleted sessions ([b43b56d](https://github.com/yohi/herdr-opencode-child-panes/commit/b43b56d7598a38447078de9c4325861efb58b162))
* correctly display command name for single-element argv ([3b6c153](https://github.com/yohi/herdr-opencode-child-panes/commit/3b6c153253d4bd721d134a450a88701eb36b362c))
* prevent child session event drops ([6cba5e9](https://github.com/yohi/herdr-opencode-child-panes/commit/6cba5e912adc61160b2bde20a4866b0acb0a8258))
* prevent child session event drops ([11e906b](https://github.com/yohi/herdr-opencode-child-panes/commit/11e906baf20c119b9b79d6c13a32269bcf7e08fc))
* integrate child session event processing ([d9f83be](https://github.com/yohi/herdr-opencode-child-panes/commit/d9f83bea0fe5f0ed21e88c51736757c282d1ba9e))
* fix child session Herdr pane attach ([4b5b820](https://github.com/yohi/herdr-opencode-child-panes/commit/4b5b820102d96dc235cd0c49d48cfa7f01c7db0e))
* fix child pane attach resend and state logging ([b5f34e5](https://github.com/yohi/herdr-opencode-child-panes/commit/b5f34e5b5fe4576f79f4f3849de725ae80e88e6f))
* preserve child pane spawn order ([63db44b](https://github.com/yohi/herdr-opencode-child-panes/commit/63db44bf81fdc971f2cddb831b609997529e03b9))
* fix child pane spawn and credential handling ([6d5d546](https://github.com/yohi/herdr-opencode-child-panes/commit/6d5d546611acf064aec631b43119e2c9fbab8968))
* safely handle empty config and invalid event input ([a3c61df](https://github.com/yohi/herdr-opencode-child-panes/commit/a3c61df9c5add59cf6014a0cb1e858b478e6c346))
* prevent child pane restart on delayed events ([543dd70](https://github.com/yohi/herdr-opencode-child-panes/commit/543dd70a9ddefcc3e66df0f450e1f5dace02860f))


### Reverts

* revert merge of issue [#18](https://github.com/yohi/herdr-opencode-child-panes/issues/18) ([63fbf3e](https://github.com/yohi/herdr-opencode-child-panes/commit/63fbf3ed40b47332b97acd00ca1ba059de3fe68c))
