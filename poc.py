#!/usr/bin/env python3
"""
Life Curation POC — YouTube 분석 스크립트
자막이 있는 YouTube 영상에서 맛집/장소 정보를 추출해 JSON으로 출력합니다.

Usage: python3 poc.py <youtube_url>
"""

import sys
import json
import subprocess
import tempfile
import os
import re

# yt-dlp가 PATH에 없는 경우(pip3 사용자 설치)를 대비해 모듈 방식으로 호출
YTDLP_CMD = [sys.executable, "-m", "yt_dlp"]

import anthropic


def extract_youtube_info(url: str) -> dict:
    """yt-dlp로 YouTube 메타데이터 및 자막 추출"""
    with tempfile.TemporaryDirectory() as tmpdir:
        # 메타데이터 추출
        meta_result = subprocess.run(
            [
                *YTDLP_CMD,
                "--skip-download",
                "--write-info-json",
                "--no-warnings",
                "--quiet",
                "-o", os.path.join(tmpdir, "video"),
                url,
            ],
            capture_output=True,
            text=True,
        )
        if meta_result.returncode != 0:
            raise RuntimeError(f"yt-dlp metadata failed: {meta_result.stderr}")

        info_file = os.path.join(tmpdir, "video.info.json")
        with open(info_file, encoding="utf-8") as f:
            info = json.load(f)

        # 자막 추출 (한국어 우선, 없으면 영어)
        subtitle_text = ""
        for lang in ["ko", "en"]:
            sub_result = subprocess.run(
                [
                    *YTDLP_CMD,
                    "--skip-download",
                    "--write-auto-subs",
                    "--sub-lang", lang,
                    "--sub-format", "vtt",
                    "--no-warnings",
                    "--quiet",
                    "-o", os.path.join(tmpdir, "sub"),
                    url,
                ],
                capture_output=True,
                text=True,
            )
            for fname in os.listdir(tmpdir):
                if fname.startswith("sub") and (fname.endswith(".vtt") or fname.endswith(".srt")):
                    with open(os.path.join(tmpdir, fname), encoding="utf-8") as f:
                        raw = f.read()
                    subtitle_text = _clean_vtt(raw)
                    break
            if subtitle_text:
                break

        return {
            "title": info.get("title", ""),
            "description": info.get("description", "")[:1000],
            "thumbnail_url": info.get("thumbnail", ""),
            "subtitle": subtitle_text[:3000],
        }


def _clean_vtt(vtt: str) -> str:
    """VTT 포맷에서 순수 텍스트만 추출"""
    lines = []
    for line in vtt.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("WEBVTT") or line.startswith("NOTE"):
            continue
        if re.match(r"^\d{2}:\d{2}", line):  # 타임스탬프 라인
            continue
        if re.match(r"^\d+$", line):  # 순번 라인
            continue
        # HTML 태그 제거
        line = re.sub(r"<[^>]+>", "", line)
        if line:
            lines.append(line)
    # 중복 제거 (자동 자막은 겹치는 라인이 많음)
    seen = set()
    deduped = []
    for line in lines:
        if line not in seen:
            seen.add(line)
            deduped.append(line)
    return " ".join(deduped)


def parse_with_claude(info: dict) -> dict:
    """Claude API로 맛집/장소 정보 파싱"""
    client = anthropic.Anthropic()

    subtitle_section = f"자막:\n{info['subtitle']}" if info["subtitle"] else "자막: 없음 (자막이 없는 영상입니다)"

    prompt = f"""다음은 YouTube 영상 정보입니다. 이 영상에서 소개된 맛집 또는 장소 정보를 추출해주세요.

제목: {info['title']}
설명: {info['description']}
{subtitle_section}

아래 JSON 형식으로만 답변하세요. JSON 외 다른 텍스트는 포함하지 마세요.
정보를 알 수 없는 필드는 null로 표시하세요.

{{
  "place_name": "맛집/장소 이름",
  "address": "주소",
  "category": "한식/카페/이탈리안/일식/데이트 등",
  "recommended_menu": ["추천 메뉴1", "추천 메뉴2"],
  "mood": "분위기 키워드 (예: 감성, 오션뷰, 조용한)",
  "thumbnail_url": "{info['thumbnail_url']}"
}}"""

    message = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=1024,
        messages=[{"role": "user", "content": prompt}],
    )

    response_text = message.content[0].text.strip()

    # JSON 블록 추출 (마크다운 코드블록 포함 대응)
    json_match = re.search(r"\{[\s\S]*\}", response_text)
    if not json_match:
        raise ValueError(f"Claude 응답에서 JSON을 찾을 수 없음: {response_text}")

    return json.loads(json_match.group())


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "YouTube URL이 필요합니다. 사용법: python3 poc.py <youtube_url>"}))
        sys.exit(1)

    url = sys.argv[1]

    try:
        info = extract_youtube_info(url)
        result = parse_with_claude(info)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except Exception as e:
        print(json.dumps({"error": str(e)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
