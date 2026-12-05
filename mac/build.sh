#!/usr/bin/env bash
# 构建 SkillHub.app（原生 Swift 壳，包住 `skillhub serve` 控制台）。
# 用法：mac/build.sh            -> 产物在 mac/build/SkillHub.app
#       mac/build.sh --install  -> 另外装到 ~/Applications
set -euo pipefail
cd "$(dirname "$0")"
VERSION=$(node -p "require('../package.json').version")
OUT=build/SkillHub.app
rm -rf build && mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"

swiftc -O -o "$OUT/Contents/MacOS/SkillHub" SkillHub.swift -framework Cocoa -framework WebKit

sed "s/__VERSION__/$VERSION/g" Info.plist > "$OUT/Contents/Info.plist"

# 图标：assets/logo.svg -> AppIcon.icns（需要 rsvg-convert：brew install librsvg）
ICONSET=build/AppIcon.iconset
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  rsvg-convert -w $s -h $s ../assets/logo.svg -o "$ICONSET/icon_${s}x${s}.png"
  rsvg-convert -w $((s*2)) -h $((s*2)) ../assets/logo.svg -o "$ICONSET/icon_${s}x${s}@2x.png"
done
iconutil -c icns "$ICONSET" -o "$OUT/Contents/Resources/AppIcon.icns"

codesign --force --sign - "$OUT" >/dev/null
echo "built $OUT ($VERSION)"

if [[ "${1:-}" == "--install" ]]; then
  mkdir -p ~/Applications
  rm -rf ~/Applications/SkillHub.app
  cp -R "$OUT" ~/Applications/
  echo "installed ~/Applications/SkillHub.app"
fi
