#!/usr/bin/env bash
# Deploy the Anvi Trust backend (ap-south-1). Idempotent.
#   ./scripts/deploy-trust.sh
set -euo pipefail
cd "$(dirname "$0")/.."
REGION=ap-south-1

echo "==> Tests"
( cd services/trust && npm ci --no-audit --no-fund >/dev/null && npm test >/dev/null ) || { echo "unit tests failed"; exit 1; }

echo "==> Secrets"
# Fingerprint pepper: created once, never rotated casually (rotation re-keys all account fingerprints).
if ! aws ssm get-parameter --region "$REGION" --name /anvi/trust/fingerprint_pepper >/dev/null 2>&1; then
  aws ssm put-parameter --region "$REGION" --name /anvi/trust/fingerprint_pepper --type SecureString \
    --value "$(python3 -c 'import secrets;print(secrets.token_urlsafe(48))')" >/dev/null
  echo "    created /anvi/trust/fingerprint_pepper"
fi

echo "==> Build & deploy"
cd infra/trust
PATH="$(cd ../../services/trust && pwd)/node_modules/.bin:$PATH" sam build >/dev/null
sam deploy --no-progressbar 2>&1 | grep -E "Successfully|Error|FAILED|No changes" || true
aws cloudformation describe-stacks --region "$REGION" --stack-name anvi-trust --query "Stacks[0].[StackStatus,Outputs[?OutputKey=='ApiUrl'].OutputValue|[0]]" --output text
