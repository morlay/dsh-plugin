#!/bin/sh
# 起 dsh web：host 必须是具体地址（上游拒绝 wildcard），默认取容器第一个非回环 IPv4。
# DSH_HOME（/dsh）挂在宿主机 apps/dsh/target/.dsh 上：profile 没装我们的 bundle、或装的**版本**不是
# 本次要的那个时，先补上。
set -eu

REGISTRY="${NPM_REGISTRY:-http://host.docker.internal:7677/}"
VERSION="${ZEPHYR_VERSION:-0.2.0-alpha.0}"
PROFILE=/dsh/profiles/web
DSH=/app/node_modules/@deepseek-ai/dsh/lib/bin.js
# 四个 bundle 一起判：只判一个的话，另一个停在旧版本照样跑旧快照。
NAMES="dsh-agent-use-profile better-session dsh-configurable-sandbox-profile dsh-session-mode-profile"

# 判据是**版本**，不是「包里有没有这个包名」：按包名判的话，发布新版本后容器一直跑旧快照 —— 症状是
# 「修了但真机没变」，而源码、产物、发布线都对。清单版本与 node_modules 里装的版本都要对上：
# 清单里写着新版本、模块还是旧的（或被人手动删了一半）同样是坏状态。
profile_fresh() {
  [ -f "$PROFILE/package.json" ] || return 1
  for name in $NAMES; do
    if ! grep -Eq "\"@morlay/$name\": \"[\^~]?$VERSION\"" "$PROFILE/package.json"; then
      echo "profile 清单里 @morlay/$name 不是 $VERSION"
      return 1
    fi
    if ! grep -q "\"version\": \"$VERSION\"" "$PROFILE/node_modules/@morlay/$name/package.json" 2>/dev/null; then
      echo "node_modules 里的 @morlay/$name 不是 $VERSION"
      return 1
    fi
  done
}

if ! profile_fresh; then
  SPECS=""
  for name in $NAMES; do
    SPECS="$SPECS @morlay/$name@$VERSION"
  done
  node "$DSH" --profile web --help > /dev/null
  printf 'registry=%s\n@morlay:registry=%s\n@deepseek-ai:registry=%s\nverify-deps-before-run=false\n' \
    "$REGISTRY" "$REGISTRY" "$REGISTRY" > "$PROFILE/.npmrc"
  # $SPECS 有意不加引号：它要按空格拆成四个包规格。
  node "$DSH" plugin --profile web add $SPECS --ignore-scripts
fi

HOST="${DSH_WEB_HOST:-}"
if [ -z "$HOST" ]; then
  HOST=$(hostname -i 2>/dev/null | awk '{print $1}')
fi
PORT="${DSH_WEB_PORT:-3000}"

exec node "$DSH" --profile web --no-open --host "$HOST" --port "$PORT"
