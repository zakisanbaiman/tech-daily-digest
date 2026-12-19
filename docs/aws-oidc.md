# GitHub Actions から AWS Secrets Manager を読む

毎朝のダイジェストは、GitHub に長期保存した `OPENAI_API_KEY` を使いません。`build` ジョブだけが GitHub OIDC で IAM ロールを assume し、AWS Secrets Manager のシークレット文字列をその実行の中で読みます。ローカルの `npm run generate` は、これまでどおり環境変数 `OPENAI_API_KEY` を使います。

ワークフローは `.github/workflows/daily.yml` です。トップレベルの `permissions` は `contents: read` のままです。OIDC 用の `id-token: write` は `build` ジョブだけに付けています（`contents: read` も維持）。`publish` と `deploy` の権限は変えていません。`deploy` の `id-token: write` は GitHub Pages 用で、このロールとは別です。

## ワークフローが認証情報を閉じる範囲

依存関係のインストール（Aikido Safe Chain と `npm ci`）が終わったあとでなければ、AWS へは繋がりません。インストールスクリプトに一時クレデンシャルを渡さないためです。

`aws-actions/configure-aws-credentials`（v6.3.2）は静的なアクセスキーを受け取らず、`vars.AWS_ROLE_ARN` を OIDC で assume します。クレデンシャルの出し方は次のとおりです。

- `aws-profile: tech-daily-digest` により、キーは `~/.aws/credentials` と `~/.aws/config` にだけ書く
- `output-env-credentials: false` と `output-credentials: false` により、ジョブの環境変数にも step output にも出さない
- セッション名は `tech-daily-digest-<run_id>-<run_attempt>`。CloudTrail でどの実行が assume したかを追える
- セッション時間は 900 秒（AssumeRoleWithWebIdentity の下限）
- audience は `sts.amazonaws.com`

`unset-current-credentials` は使っていません。このアクションでは、assume の前に既存の環境変数を空にするだけです。後続ステップへクレデンシャルが残ることは止めません。さらに v6.3.2 では、その消去は `output-env-credentials` が true のときだけ動きます。環境変数へ出さない設定と組み合わせると、フラグ自体は効きません。

代わりに、シークレットの取得と `npm run generate` を同じステップにまとめています。

1. そのプロセスに残っている `AWS_ACCESS_KEY_ID` などを unset する（環境変数はプロファイルより優先されるため）
2. `aws secretsmanager get-secret-value --secret-id "$OPENAI_SECRET_ID" --query SecretString --output text` で読む
3. 空、`None`、改行を含む値はここで失敗する。値はログに出さない
4. 直後に `::add-mask::` する（`%` はランナーのコマンド仕様に合わせて `%25` にしてから渡す）
5. プロファイルファイルを削除し、AWS 用の環境変数を unset する
6. `OPENAI_API_KEY` は `npm run generate` の子プロセスにだけ渡す。`GITHUB_ENV` には書かない

ステップが失敗しても `EXIT` トラップがプロファイルファイルを消します。その次のステップでも、成果物のアップロードの前に同じファイルを削除し、もし環境変数へ出ていた場合に備えて `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_SESSION_TOKEN` / `AWS_PROFILE` を空文字で上書きします。AWS CLI は空文字を未設定として扱います。アップロード処理自体は AWS を呼びません。

## 1. OIDC プロバイダ

アカウントに1つあれば足ります。すでにある場合は作り直さないでください。

| 項目 | 値 |
| --- | --- |
| プロバイダの URL | `https://token.actions.githubusercontent.com` |
| 対象者（Audience） | `sts.amazonaws.com` |

IAM の信頼の境界はサムプリントではありません。URL と、下の信頼ポリシーの `sub` / `aud` です。コンソールの「プロバイダを追加」で OpenID Connect を選び、URL と audience を入れるだけで足ります。CLI がサムプリントを必須にする場合は、コンソールが表示する値を使ってください。認証の判定には使いません。

プロバイダ ARN は次の形です。`https://` は付きません。

```text
arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com
```

## 2. IAM ロールの信頼ポリシー

ロール（例: `tech-daily-digest-github`）の信頼ポリシーです。`sub` は `StringEquals` で main ブランチの実行だけにします。ワイルドカードにはしません。

`schedule`（既定ブランチが main のとき）と、main を選んだ `workflow_dispatch` の `sub` はどちらもこの値です。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:sub": "repo:zakisanbaiman/tech-daily-digest:ref:refs/heads/main",
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com"
        }
      }
    }
  ]
}
```

`ACCOUNT_ID` は 12 桁の AWS アカウント ID に置き換えます。

main 以外のブランチで `workflow_dispatch` すると、`sub` は `repo:zakisanbaiman/tech-daily-digest:ref:refs/heads/<branch>` になり、このポリシーで拒否されます。拒否されるのが意図した動作です。PR ブランチから「とりあえず実行」して成功確認はできません。成功確認は、このワークフローが main に入ったあと、main を選んで手動実行します。

この `sub` は「main 上のどのワークフローファイルか」までは絞りません。このリポジトリで main から AWS を呼ぶのは `daily.yml` の `build` だけです。ワークフローファイルまで固定する場合は、同じ `StringEquals` に次を足せます。

```text
"token.actions.githubusercontent.com:job_workflow_ref": "zakisanbaiman/tech-daily-digest/.github/workflows/daily.yml@refs/heads/main"
```

## 3. 権限ポリシー

`secretsmanager:GetSecretValue` を、そのシークレット1つの ARN だけに許可します。Secrets Manager の ARN には末尾にハイフンと 6 文字のランダムなサフィックスが付きます。コンソールのシークレット詳細に出る ARN をそのまま貼ってください。名前だけの ARN や `secret:名前-*` は、別のシークレットに広がることがあります。

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "GetOpenAiApiKey",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:REGION:ACCOUNT_ID:secret:tech-daily-digest/openai-api-key-AbCdEf"
    }
  ]
}
```

暗号化が AWS マネージドキー `aws/secretsmanager` のときは、これ以外の権限は要りません。

カスタマー管理キー（CMK）で暗号化しているときだけ、`kms:Decrypt` をそのキー ARN に足します。`kms:ViaService` で Secrets Manager 経由に限ってください。CMK を使わないロールに、このステートメントは付けません。

```json
{
  "Sid": "DecryptOpenAiApiKey",
  "Effect": "Allow",
  "Action": "kms:Decrypt",
  "Resource": "arn:aws:kms:REGION:ACCOUNT_ID:key/KEY_ID",
  "Condition": {
    "StringEquals": {
      "kms:ViaService": "secretsmanager.REGION.amazonaws.com"
    }
  }
}
```

`REGION` はシークレットがあるリージョンです（例: `ap-northeast-1`）。ワークフローの `AWS_REGION` と同じにします。

## 4. シークレットの中身

SecretString は OpenAI API キーそのものです。JSON（`{"OPENAI_API_KEY":"sk-..."}` など）にはしません。ワークフローは `SecretString` をそのまま `OPENAI_API_KEY` に渡します。改行を含む値は失敗させます。

```bash
aws secretsmanager create-secret \
  --region ap-northeast-1 \
  --name tech-daily-digest/openai-api-key \
  --description "OpenAI API key for tech-daily-digest GitHub Actions" \
  --secret-string 'PASTE_THE_RAW_API_KEY'
```

作成後に表示される ARN を、権限ポリシーの `Resource` に使います。

## 5. リポジトリ変数

次の3つは GitHub の **Variables** です。Secrets ではありません。ワークフローは `vars.*` を読むので、Secrets に入れても値は渡りません。

Settings → Secrets and variables → Actions → Variables

| 変数 | 例 | 用途 |
| --- | --- | --- |
| `AWS_ROLE_ARN` | `arn:aws:iam::123456789012:role/tech-daily-digest-github` | assume するロール |
| `AWS_REGION` | `ap-northeast-1` | STS と Secrets Manager のリージョン |
| `OPENAI_SECRET_ID` | `tech-daily-digest/openai-api-key` | `get-secret-value` の `--secret-id`。名前でもフル ARN でもよい |

未設定、空白、ロール ARN やリージョンの形が違う場合は、assume する前のステップで失敗します。シークレットが空の場合は generate ステップで失敗します。どちらの失敗でも値そのものはログに出しません。

## 6. 移行手順

古い `OPENAI_API_KEY` リポジトリシークレットは、main での成功を見るまで残します。先に消すと、切り戻しのときにキーがありません。

1. 上の OIDC プロバイダ、IAM ロール（信頼ポリシーと権限ポリシー）、Secrets Manager のシークレットを作る。シークレットの値は、いま GitHub に入っているキーと同じものでよい。
2. 3つのリポジトリ変数を Variables に入れる。
3. この変更を main にマージする。
4. Actions の `daily-digest` を **main** で `workflow_dispatch` する。`Generate digest` が成功し、公開されたダイジェストに AI 要約が載ることを確認する。
5. main 以外のブランチからの `workflow_dispatch` は、信頼ポリシーで AssumeRole が拒否される。これは失敗ではなく、そのブランチに権限を渡さないための動作。
6. 成功を確認してから、リポジトリシークレット `OPENAI_API_KEY` を削除する。
7. OpenAI のダッシュボードで API キーをローテーションする。新しい値を Secrets Manager に `put-secret-value` し、もう一度 main で `workflow_dispatch` して要約が付くことを確認する。そのあと古い OpenAI キーを無効化する。GitHub に残っていた値を使えなくするための手順です。

```bash
aws secretsmanager put-secret-value \
  --region ap-northeast-1 \
  --secret-id tech-daily-digest/openai-api-key \
  --secret-string 'PASTE_THE_NEW_RAW_API_KEY'
```

## 失敗したときの見方

| 症状 | 原因の見当 |
| --- | --- |
| `Missing repository variable` | Variables が無い、または Secrets 側に入れてしまっている |
| `Invalid AWS_ROLE_ARN` / `Invalid AWS_REGION` | 変数の形が違う。ログには値を出さない |
| `Could not assume role` や `Not authorized to perform sts:AssumeRoleWithWebIdentity` | 信頼ポリシーの `sub` が main と違う（ブランチ実行を含む）、audience が `sts.amazonaws.com` でない、プロバイダ ARN のアカウントが違う |
| `AccessDeniedException` on `GetSecretValue` | 権限ポリシーの ARN がサフィックス込みの実 ARN と違う |
| `AccessDeniedException` on `kms:Decrypt` | CMK を使っている。上の `kms:Decrypt` ステートメントを足す |
| `Empty secret` | SecretString が空。JSON で包んでいる場合はキーそのものに直す |
| ジョブは成功するが要約が無い | アプリはキーが空だと要約なしで続行する。generate ステップが空キーで落ちるので、ここまで来ているならキーは渡っている。OpenAI 側の拒否はジョブログの `[summarize]` を見る |
