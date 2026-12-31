#!/usr/bin/env bash
set -euo pipefail

# Single executable source for the GitHub deploy-contract job and local
# pre-push validation.  Keep the command list here so CI and developer checks
# cannot silently drift apart.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PNPM="${ROOT_DIR}/scripts/ci/pnpm-exact.sh"
INSTALL_COLLECTIONS=0
PART=""
PARTS="contracts python-release python-pi4 python-rest"
# Both sources below install this exact version.
COMMUNITY_GENERAL_VERSION="14.1.0"

usage() {
  cat <<'EOF'
Usage: scripts/ci/run-deploy-contracts-local.sh [--install-collections] [--part PART]

Runs the same deployment contract, safety, inventory, and Ansible validation
used by the GitHub deploy-contract job. It never contacts managed hosts.

Options:
  --install-collections  Install the repository-required community.general
                         Ansible collection before validation.
  --part PART            Run one CI job part: contracts (all but the deploy
                         Python tests), python-release, python-pi4, or
                         python-rest. Without it, everything runs.
EOF
}

while (($#)); do
  case "$1" in
    --install-collections)
      INSTALL_COLLECTIONS=1
      ;;
    --part)
      if (($# < 2)) || [[ " $PARTS " != *" $2 "* ]] || [[ "$2" == *" "* || -z "$2" ]]; then
        echo "[ERROR] --part must be one of: $PARTS" >&2
        exit 2
      fi
      PART="$2"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[ERROR] unsupported argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

for command in bash python3 ansible-inventory ansible-playbook ansible-galaxy; do
  if ! command -v "$command" >/dev/null 2>&1; then
    echo "[ERROR] required command is missing: $command" >&2
    echo "[ERROR] install ansible-core before running deploy contracts" >&2
    exit 2
  fi
done

echo "[deploy-contract] resolve repository pnpm toolchain before side effects"
"$PNPM" --version

if ((INSTALL_COLLECTIONS)); then
  # --no-deps: the only dependency serves inventory plugins this repository does
  # not use, and resolving it needs Galaxy even when installing from GitHub.
  if ! ansible-galaxy collection install --no-deps \
    "community.general:${COMMUNITY_GENERAL_VERSION}"; then
    echo "[deploy-contract] Galaxy is unavailable; install the same version from GitHub" >&2
    ansible-galaxy collection install --no-deps \
      "git+https://github.com/ansible-collections/community.general.git,${COMMUNITY_GENERAL_VERSION}"
  fi
elif ! ansible-galaxy collection list community.general 2>/dev/null \
  | grep -Eq '^community\.general[[:space:]]'; then
  echo "[ERROR] required Ansible collection is missing: community.general" >&2
  echo "[ERROR] rerun with --install-collections" >&2
  exit 2
fi

TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/raspi-deploy-contracts.XXXXXX")"
cleanup() {
  rm -rf "$TEMP_DIR"
}
trap cleanup EXIT HUP INT TERM

cd "$ROOT_DIR"
export ADMIN_ALLOW_NETS="${ADMIN_ALLOW_NETS:-127.0.0.1/32}"

if [[ "$PART" == python-* ]]; then
  echo "[deploy-contract] deploy Python tests: $PART"
  python3 scripts/ci/deploy_contract_python_tests.py "$PART"
  exit 0
fi

echo "[deploy-contract] parse all Ansible Jinja templates"
python3 scripts/ci/ansible_template_contracts.py

echo "[deploy-contract] shell and deployment lifecycle contracts"
bash -n scripts/update-all-clients.sh
bash -n scripts/server/deploy.sh
bash -n scripts/server/deploy-detached.sh
bash scripts/deploy/tests/test-single-deploy-entrypoint.sh
bash scripts/deploy/tests/test-terminal-runtime-manifest-docker.sh
bash scripts/deploy/tests/test-web-static-routing.sh
if [[ -z "$PART" ]]; then
  python3 -m unittest discover -s scripts/deploy/tests -p 'test_*.py'
fi
bash scripts/server/tests/test_storage_maintenance_retention.sh
bash scripts/client/tests/test_pi4_storage_maintenance.sh
bash scripts/client/tests/test_setup_signage_lite_tls.sh
python3 scripts/deploy/tests/test-client-agent-lifecycle-selection.py
bash scripts/deploy/tests/test-signage-deploy-maintenance.sh
bash scripts/deploy/tests/test-deploy-status-postgres-observability.sh
bash scripts/deploy/tests/test-deploy-status-postgres.sh
bash scripts/deploy/tests/test-postgres-role-boundaries.sh
bash scripts/deploy/tests/test-production-database-wiring.sh

echo "[deploy-contract] rollback and release safety contracts"
bash scripts/deploy/tests/test-deploy-safety-contracts.sh
bash scripts/deploy/tests/test-verify-phase12-real.sh
bash scripts/deploy/tests/test-operator-scripts-tls-default.sh

echo "[deploy-contract] inventories and Ansible playbooks"
ANSIBLE_SOURCE_DIRECTORY="$ROOT_DIR/infrastructure/ansible"
ANSIBLE_DIRECTORY="$TEMP_DIR/ansible"
VAULT_PLACEHOLDERS="$ROOT_DIR/infrastructure/ansible/normal-factory-vault-placeholders.yml"
python3 "$ROOT_DIR/scripts/ci/prepare_redacted_ansible_context.py" \
  --source "$ANSIBLE_SOURCE_DIRECTORY" \
  --output "$ANSIBLE_DIRECTORY"
export ANSIBLE_CONFIG="$ANSIBLE_DIRECTORY/ansible.cfg"
export ANSIBLE_ROLES_PATH="$ANSIBLE_DIRECTORY/roles"
READ_ONLY_ANSIBLE_CONFIG="$ANSIBLE_DIRECTORY/ansible-readonly.cfg"

STATIC_PLAYBOOKS=(
  playbooks/deploy-release-standard.yml
  playbooks/server-config-release.yml
  playbooks/prepare-pi5-runtime-permissions.yml
  playbooks/prepare-pi5-database-roles.yml
  playbooks/prepare-pi5-admin-network-policy.yml
  playbooks/prepare-pi5-power-dispatcher.yml
  playbooks/prepare-pi5-wifi-reconnect.yml
  playbooks/prepare-pi5-time-server.yml
  playbooks/prepare-pi5-hang-record.yml
  playbooks/prepare-pi5-security-scans.yml
  playbooks/prepare-client-local-ca-trust.yml
  playbooks/activate-pi5-local-ca-certificate.yml
  playbooks/verify-client-local-tls.yml
  playbooks/health-check.yml
  playbooks/manage-system-configs.yml
  playbooks/manage-app-configs.yml
  playbooks/restart-services.yml
  playbooks/ping.yml
)

cd "$ANSIBLE_DIRECTORY"
for inventory in inventory.yml; do
  output="$TEMP_DIR/${inventory%.yml}.json"
  ANSIBLE_CONFIG="$READ_ONLY_ANSIBLE_CONFIG" \
    ansible-inventory -i "$inventory" \
      --extra-vars "@$VAULT_PLACEHOLDERS" \
      --list > "$output"
  python3 -m json.tool "$output" >/dev/null
done
for playbook in "${STATIC_PLAYBOOKS[@]}"; do
  ansible-playbook --syntax-check "$playbook" -i inventory.yml \
    --extra-vars "@$VAULT_PLACEHOLDERS"
done
echo "[deploy-contract] all checks passed"
