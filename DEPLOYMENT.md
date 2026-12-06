# EventITadmins 本番運用準備・GitHub Pages公開手順

## GitHub Pagesのビルドと公開

- 公開URLは `https://sudachilab.github.io/EventITadmins/` です。リポジトリの `main` ブランチへのpushでGitHub Actionsがビルド・デプロイし、`workflow_dispatch`からの手動実行にも対応します。
- 既存の公開許可リストを使い、ビルド成果物を `pages-public/` に生成します。ソースを変更した後は `npm run pages:build` を実行してください。開発中は `npm run pages:watch` で `html/`、`css/`、`js/` の変更を監視できます。
- GitHub ActionsのRepository variablesに次のFirebase Web設定値を登録してください。これらはブラウザーへ配信される公開クライアント設定であり、秘密鍵ではありません。
  - `FIREBASE_API_KEY`
  - `FIREBASE_AUTH_DOMAIN`
  - `FIREBASE_APP_ID`
- FirebaseプロジェクトIDはビルド時に `eventitadmins-87e10` に固定されます。別プロジェクトの設定値は組み込みません。必要なActions variablesがない場合、ビルドは失敗し、デプロイされません。
- `pages-public/` は生成物でGit管理対象外です。手編集せず、元の `html/`、`css/`、`js/` を編集してください。公開許可リスト外の `.env`、認証情報、ログ、Rules、Indexes、運用手順書、Functions、開発用ページは成果物に含めません。
- Firebaseのサービスアカウント鍵、秘密鍵、OAuth client secretはActions variablesや公開成果物に置かないでください。Web API keyは公開値ですが、Firebase/Google Cloud側で利用APIや必要な制限を確認してください。
- 公開前の承認を必須にするため、GitHubの `github-pages` EnvironmentにRequired reviewersを設定し、設定完了前はWorkflowを有効化しないでください。Workflowファイル作成だけではGitHubリポジトリのEnvironment保護設定は変更されません。
- GitHubの **Settings > Pages > Build and deployment** でSourceを **GitHub Actions** に設定してください。Workflowの対象ブランチは `main` です。既定ブランチが異なる場合はWorkflowのブランチ名を合わせてください。
- Firebase Hostingは公開先として使用しません。`firebase.json`のHosting設定と `pages-public/` は、Firebase Emulatorでのローカル確認用です。誤操作防止のため、Firebase Hostingのpredeploy hookは公開を拒否します。

## Firebase Console初期設定チェックリスト

Console権限を持つ管理者が、EventIT本体ではなくEventITadmins専用プロジェクトで確認します。

- [ ] プロジェクトIDが `eventitadmins-87e10` であり、EventIT本体と別プロジェクトであることを照合する。
- [ ] Sparkプランであることを確認する。Blazeへの変更、課金設定、Functionsの追加は行わない。
- [ ] Firestoreの既定データベース `(default)` とリージョン `asia-northeast2` を確認する。
- [ ] Firebase AuthenticationでGoogleプロバイダーのみを有効化し、サポートメールを設定する。Microsoftプロバイダーは有効化しない。
- [ ] Authenticationの承認済みドメインに `sudachilab.github.io` を追加する。`/EventITadmins/` のパスは登録しない。カスタムドメインを使う場合はそのホスト名も登録する。
- [ ] Firebase Webアプリの設定からAPI key、Auth domain、App IDを取得し、対応するGitHub Actions Repository variablesに登録する。サービスアカウント鍵やOAuth secretは登録しない。
- [ ] OAuth同意画面／ブランド設定が求められた場合はEventITadmins用プロジェクトで設定する。
- [ ] `firestore.rules` と `firestore.indexes.json` をレビューし、適用承認を得る。本作業では本番へ適用していない。

## 初期オーナー登録手順

アプリからの自己昇格はできません。最初のオーナーのみ、信頼されたEventITadminsプロジェクト管理者がConsoleで登録します。

1. GitHub Pages公開後、初期オーナー本人がEventITadminsのログイン画面でGoogleログインします。
2. 未登録案内に表示されたUIDと確認済みメールアドレスを、信頼できるプロジェクト管理者へ安全に伝えます。認証トークンやパスワードは共有しません。
3. 管理者はFirebase ConsoleでEventITadminsの `(default)` Firestoreを開き、コレクション `adminUsers`、ドキュメントIDをそのUIDとして作成します。
4. 次のフィールドを設定します。
   - `active`: boolean `true`
   - `email`: Authentication上の確認済みメールアドレスと完全一致する文字列
   - `role`: string `"owner"`
5. 本人がログインし直し、管理画面へ入れることを確認します。その後、管理者管理画面から必要最小限のユーザーを登録します。

このConsole登録は本番データ作成にあたるため、この準備作業では実施していません。EventIT本体のFirestoreは変更しません。

## リリース前チェックリスト

- [x] 公開許可リストとGitHub Pages専用成果物生成を用意
- [x] `/EventITadmins/` のサブパスに対応した内部遷移とQR URLを生成
- [x] Firebase Web設定をGitHub ActionsのRepository variablesから成果物へ注入
- [x] Actionsでビルド・Pages artifact作成・デプロイするWorkflowを用意
- [ ] Firebase Consoleでプロジェクト、Spark、Firestore、Google Authentication、承認済みドメインを確認
- [ ] Repository variablesを登録し、GitHub PagesのSourceをGitHub Actionsに設定
- [ ] `github-pages` EnvironmentにRequired reviewersを設定し、公開承認ゲートを有効化
- [ ] Rules・Indexesを承認済みの手順で本番適用
- [ ] 初期オーナーをConsole登録し、ログインを確認
- [ ] 公開承認後にGitHub Actionsを実行

## EventIT参加者情報の読み取り連携

参加者同期は停止中です。実装には `participants` と `creator_auth` を返す既存読み取り専用APIの接続先・認証方式・レスポンス仕様、または現行Rulesでの読み取り許可確認が必要です。EventIT本体のRules・設定・データ変更や権限回避は行いません。Spark要件のため、新規Cloud Functionsによる中継も追加しません。

## ローカルコマンド

```powershell
npm run pages:build
npm run pages:watch
firebase emulators:start --only auth,firestore,hosting --project demo-eventitadmins
```

ローカルHosting Emulatorは `pages-public/` を配信します。Firebase Emulator接続はローカルホストで `?emulator=1` を指定してください。本番資格情報・本番データを使わないでください。Rules Emulatorテストは `functions` ディレクトリで `npm run test:rules` を実行します。
