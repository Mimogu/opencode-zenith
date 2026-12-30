set -euo pipefail
export GIT_PAGER=cat PAGER=cat
git clone --quiet --depth 1 --branch "v$1" --single-branch --filter=blob:none --sparse https://github.com/anomalyco/opencode.git source
cd source
git sparse-checkout set packages/desktop
git apply --check /assets/inline-slash.patch
git apply /assets/inline-slash.patch
git --no-pager diff --check
cd packages/desktop
export OPENCODE_RUNE_BUILD_CHANNEL=stable OPENCODE_RUNE_VERSION="$1"
cargo build --locked --profile dev-fast -p opencode-desktop --bin opencode-desktop -j2
cp target/dev-fast/opencode-desktop /work/app
cp apps/desktop/assets/fixture.json /work/fixture.json
