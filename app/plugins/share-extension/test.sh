#!/bin/sh
# 공유 확장 순수 로직(ShareCore.swift) 검증. Mac(Xcode 명령줄 도구)에서 실행한다.
set -e
cd "$(dirname "$0")"
out="${TMPDIR:-/tmp}/lc-share-core-tests"
swiftc -o "$out" ShareCore.swift tests/main.swift
"$out"
