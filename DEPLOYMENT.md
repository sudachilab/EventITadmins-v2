# EventITadmins 本番運用準備・GitHub Pages公開手順

## GitHub Pagesのビルドと公開

- 公開URLは `https://sudachilab.github.io/EventITadmins/` です。リポジトリの `main` ブランチへのpushでGitHub Actionsがビルド・デプロイし、`workflow_dispatch`からの手動実行にも対応します。
- 既存の公開許可リストを使い、ビルド成果物を `pages-public/` に生成します。ソースを変更した後は `npm run pages:build` を実行してください。開発中は `npm run pages:watch` で `html/`、`css/`、`js/` の変更を監視できます。
- GitHub ActionsのRepository variablesに次のFirebase Web設定値を登録してください。これらはブラウザーへ配信される公開クライアント設定であり、秘密鍵ではありません。
  - `FIREBASE_API_KEY`
  - `FIREBASE_AUTH_DOMAIN`
  - `FIREBASE_APP_ID`
- FirebaseプロジェクトIDはビルド時に `eventitadmins-87e10` に固定されます。Web API key等はブラウザーへ配信される公開クライアント設定であり、秘密鍵ではありません。別プロジェクトの設定値は組み込みません。必要なActions variablesがない場合、ビルドは失敗し、デプロイされません。
- `pages-public/` は生成物でGit管理対象外です。手編集せず、元の `html/`、`css/`、`js/` を編集してください。公開許可リスト外の `.env`、認証情報、ログ、Rules、Indexes、運用手順書、Functions、開発用ページは成果物に含めません。
- Firebaseのサービスアカウント鍵、秘密鍵、OAuth client secretはActions variablesや公開成果物に置かないでください。Web API keyは公開値ですが、Firebase/Google Cloud側で利用APIや必要な制限を確認してください。
- 公開前の承認を必須にするため、GitHubの `github-pages` EnvironmentにRequired reviewersを設定し、設定完了前はWorkflowを有効化しないでください。Workflowファイル作成だけではGitHubリポジトリのEnvironment保護設定は変更されません。
- GitHubの **Settings > Pages > Build and deployment** でSourceを **GitHub Actions** に設定してください。Workflowの対象ブランチは `main` です。既定ブランチが異なる場合はWorkflowのブランチ名を合わせてください。
- Firebase Hostingは公開先として使用しません。`firebase.json`のHosting設定と `pages-public/` は、Firebase Emulatorでのローカル確認用です。誤操作防止のため、Firebase Hostingのpredeploy hookは公開を拒否します。

## Firebase Console初期設定チェックリスト

Console権限を持つ管理者が、EventIT本体ではなくEventITadmins専用プロジェクトで確認します。

- [ ] プロジェクトIDが `eventitadmins-87e10` であり、EventIT本体と別プロジェクトであることを照合する。
- [ ] Sparkプランであることを確認する。Blazeへの変更、課金設定、Functionsの追加は行わない。
- [ ] Firestoreの既定データベース `(default)` とリージョン `asia-northeast1` を確認する。2026-12-06の読み取り専用確認では、このリージョンに既存DBがありました。DBの再作成やリージョン変更は行わないでください。
- [ ] Firebase AuthenticationでGoogleプロバイダーのみを有効化し、サポートメールを設定する。Microsoftプロバイダーは有効化しない。
- [ ] Authenticationの承認済みドメインに `sudachilab.github.io` を追加する。`/EventITadmins/` のパスは登録しない。カスタムドメインを使う場合はそのホスト名も登録する。
- [ ] Firebase Webアプリの設定からAPI key、Auth domain、App IDを取得し、対応するGitHub Actions Repository variablesに登録する。サービスアカウント鍵やOAuth secretは登録しない。
- [ ] OAuth同意画面／ブランド設定が求められた場合はEventITadmins用プロジェクトで設定する。
- [ ] `firestore.rules` と `firestore.indexes.json` をレビューし、適用承認を得る。本作業では本番へ適用していない。

## 初期オーナー登録手順

アプリからの自己昇格はできません。最初のオーナーのみ、信頼されたEventITadminsプロジェクト管理者がConsoleで登録します。既に`adminUsers/{UID}`を`active: true`と`email`だけで作成済みの場合は、その同じドキュメントに`role: "owner"`（string）を追加してください。UIDを変えたり、別ドキュメントを作ったりする必要はありません。

1. GitHub Pages公開後、初期オーナー本人がEventITadminsのログイン画面でGoogleログインします。
2. 未登録案内に表示されたUIDと確認済みメールアドレスを、信頼できるプロジェクト管理者へ安全に伝えます。認証トークンやパスワードは共有しません。
3. 管理者はFirebase ConsoleでEventITadminsの `(default)` Firestoreを開き、コレクション `adminUsers`、ドキュメントIDをそのUIDとして作成します。
4. 次のフィールドを設定します。
   - `active`: boolean `true`
   - `email`: Authentication上の確認済みメールアドレスと完全一致する文字列
   - `role`: string `"owner"`
5. 本人がログインし直し、管理画面へ入れることを確認します。その後、管理者管理画面から必要最小限のユーザーを登録します。

このConsole登録は本番データ作成にあたるため、この準備作業では実施していません。EventIT本体のFirestoreは変更しません。

## Firestoreの認可・データ構造

- Rulesは認証済みかつメール確認済みのユーザーを前提にし、`adminUsers/{Firebase Auth UID}`の`active == true`と`email`の完全一致を管理者条件にします。`role == "owner"`は管理者管理の追加条件です。自己登録・権限変更・データ削除は許可されず、その他のパスは最後のcatch-allで拒否されます。
- `participants`と`creator_auth`のアプリ側書き込みは拒否されます。参加者同期を行うCloud FunctionsはAdmin SDKでEventITから読み取り、EventITadmins側へコピーします。Admin SDKはFirestore Rulesを迂回するため、同期関数の実装と実行サービスアカウントIAMが重要です。
- 管理画面はブラウザーのFirestore SDKから直接読み書きします。`functions/index.js`のHTTP APIは別経路ですが、認証条件も同じ`adminUsers/{UID}`（active/email完全一致）を参照します。`ADMIN_EMAILS`だけでFunctions APIの管理者権限を決める動作にはしません。
- 現在の複合インデックスは`sessions(cardId, startsAt)`と`qrs(cardId, sessionId)`です。コード中の複合条件＋並び順クエリに対応します。単一フィールドの絞り込み・並び替えはFirestore標準インデックスを利用します。
- 2026-12-06の読み取り専用確認では、本番の複合インデックスは0件でした。上記2件はローカルの`firestore.indexes.json`に定義済みですが、未適用のため、これらの複合クエリは本番で失敗する可能性があります。承認後にIndexesだけを適用してください。

## EventITとの参加者読み取り連携

`functions/index.js`の同期処理はソースプロジェクトを`eventit-b170f`に固定し、`participants`と`creator_auth`を読み取ります。ソースへの書き込み処理はありません。同期先は現在のEventITadminsプロジェクトです。

同期を運用するには、Cloud Functionsの実行サービスアカウントを特定し、EventIT本体プロジェクトのIAM管理者から読み取り専用権限を付与してもらう必要があります。標準の`roles/datastore.viewer`はプロジェクト範囲の読み取り権限です。付与範囲を狭める場合は、Firestore読取に必要な権限だけのカスタムロールを検討してください。Firestore Security Rulesの変更やEventIT側データ変更は不要です。実際のIAM権限・同期実行可否はConsoleで確認していません。

HTTP FunctionsはCloud Functions v2です。本番配置には対象FirebaseプロジェクトでのFunctions利用可否・課金プラン・実行サービスアカウントをConsoleで確認し、承認後にのみデプロイしてください。GitHub Pagesの管理画面は現在ブラウザーFirestore SDK経由でデータ操作し、HTTP Functionsを呼び出す構成ではありません。

## 環境変数・設定値

| 名前 | 設定場所 | 用途 |
|---|---|---|
| `FIREBASE_API_KEY` | GitHub Repository variables | Pagesで使うFirebase Web設定 |
| `FIREBASE_AUTH_DOMAIN` | GitHub Repository variables | Pagesで使うFirebase Web設定 |
| `FIREBASE_APP_ID` | GitHub Repository variables | Pagesで使うFirebase Web設定 |
| `PUBLIC_BASE_URL` | Functions parameter（Functionsを使用する場合） | FunctionsのQR発行URL生成。GitHub Pagesのサブパスを含むURL形式は現行コードで未対応のため、Functions経由のQR発行は未接続・未検証 |
| `ADMIN_EMAILS` | Composeの旧Python/MySQL APIのみ | 旧APIの管理者許可リスト。Firebase Web/Functionsの認可には使わない |
| `GOOGLE_CLIENT_ID` | Composeの旧Python/MySQL APIのみ | 旧APIのGoogle ID token検証用。Firebase Auth設定とは別 |
| `EVENTIT_FIRESTORE_PROJECT_ID` | Composeの旧Python/MySQL API | 読み取り先を`eventit-b170f`に固定する検査。サービスアカウント認証情報はADCで提供 |

Functionsの管理者認可には環境変数のメールリストを使わず、EventITadmins側の`adminUsers/{UID}`を使います。実行時のEventIT読み取りには、Functions実行サービスアカウントのADCを使います。

## 承認後のFirebase CLI操作

この作業では実行していません。`firebase deploy`はHostingを含めず、Rules/IndexesやFunctionsを個別に指定し、必ず対象プロジェクトを明示してください。

```powershell
firebase deploy --only firestore:rules,firestore:indexes --project eventitadmins-87e10
firebase deploy --only functions --project eventitadmins-87e10
```

Functionsを使わない場合、2つ目のコマンドは実行しません。Rules/Indexesの適用、Functionsデプロイ、GitHub Pagesへのpush/公開はいずれも事前承認後に実施します。

## リリース前チェックリスト

- [x] 公開許可リストとGitHub Pages専用成果物生成を用意
- [x] `/EventITadmins/` のサブパスに対応した内部遷移とQR URLを生成
- [x] Firebase Web設定をGitHub ActionsのRepository variablesから成果物へ注入
- [x] Actionsでビルド・Pages artifact作成・デプロイするWorkflowを用意
- [ ] Firebase Consoleでプロジェクト、Spark、Firestore、Google Authentication、承認済みドメインを確認
- [ ] Repository variablesを登録し、GitHub PagesのSourceをGitHub Actionsに設定
- [ ] `github-pages` EnvironmentにRequired reviewersを設定し、公開承認ゲートを有効化
- [ ] Rules・Indexesを承認済みの手順で本番適用
- [ ] Firestoreの削除保護・Point-in-Time Recoveryはどちらも2026-12-06時点で無効。要件・費用を確認して運用承認後に設定
- [ ] 初期オーナーの既存`adminUsers/{UID}`に`role: "owner"`を確認・設定
- [ ] EventIT本体IAMで同期関数の読み取り専用権限を確認
- [ ] Cloud Functionsの利用条件と実行サービスアカウントを確認（使用する場合）
- [ ] Functions経由のQR発行を使う場合、GitHub Pagesサブパス対応を実装・検証
- [ ] 公開承認後にGitHub Actionsを実行

## ローカルコマンド

```powershell
npm run pages:build
npm run pages:watch
firebase emulators:start --only auth,firestore,hosting --project demo-eventitadmins
```

ローカルHosting Emulatorは `pages-public/` を配信します。Firebase Emulator接続はローカルホストで `?emulator=1` を指定してください。本番資格情報・本番データを使わないでください。Rules Emulatorテストは `functions` ディレクトリで `npm run test:rules` を実行します。
