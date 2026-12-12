#!/usr/bin/env python3
"""메타 뮤즈용 릴레이 클라이언트.

표준 라이브러리만 씁니다. 공용 키는 오직 환경변수 RELAY_SHARED_KEY 에서만 읽고,
어떤 경우에도 화면·로그·프롬프트에 평문으로 남기지 않습니다.

    export RELAY_BASE_URL="https://<내 Render 주소>"
    export RELAY_SHARED_KEY="..."          # 절대 채팅·코드에 붙이지 말 것

    python3 muse_relay.py signal            # 대기 있는지만 확인
    python3 muse_relay.py signal --quiet    # 있으면 종료코드 0, 없으면 10
    python3 muse_relay.py pending           # 내 몫(web, agent-room) 대기 항목
    python3 muse_relay.py pending --source web,pickle
    python3 muse_relay.py reply --id <항목ID> --text "답변"
    python3 muse_relay.py reply --id <항목ID> --file answer.txt
    python3 muse_relay.py feed --limit 20   # 전체 대화(읽기 전용)

60초 폴링 예시(뮤즈 쪽 지침):
    signal 이 false 면 아무것도 하지 않고, true 일 때만 pending → 답을 쓰고 reply.
    429 가 오면 Retry-After 초만큼 쉬고, 3회 연속 실패하면 사람에게 알린다.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT = 20


def _fail(message: str, code: int = 2) -> "None":
    print(f"오류: {message}", file=sys.stderr)
    raise SystemExit(code)


def _base_url(argument: str | None) -> str:
    base = (argument or os.environ.get("RELAY_BASE_URL") or "").strip().rstrip("/")
    if not base:
        _fail("RELAY_BASE_URL 환경변수나 --base 옵션으로 릴레이 주소를 주세요.")
    return base


def _api_key() -> str:
    key = (os.environ.get("RELAY_SHARED_KEY") or "").strip()
    if not key:
        _fail("RELAY_SHARED_KEY 환경변수가 비어 있습니다. 값을 출력하지 말고 환경변수로만 넣으세요.")
    return key


def request(base: str, method: str, path: str, body: dict | None = None) -> dict:
    data = None
    headers = {"X-API-Key": _api_key(), "Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as response:
            payload = response.read().decode("utf-8") or "{}"
            return json.loads(payload)
    except urllib.error.HTTPError as error:
        retry_after = error.headers.get("Retry-After")
        detail = error.read().decode("utf-8", "ignore")
        if error.code == 429:
            _fail(f"요청이 너무 많습니다. Retry-After={retry_after or 60}", code=3)
        _fail(f"HTTP {error.code}: {detail}", code=4)
    except urllib.error.URLError as error:
        _fail(f"서버에 연결하지 못했습니다: {error.reason}", code=5)
    return {}


def _print(payload: dict, pretty: bool) -> None:
    if pretty:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(json.dumps(payload, ensure_ascii=False))


def cmd_signal(args: argparse.Namespace) -> int:
    base = _base_url(args.base)
    query = ""
    if args.source:
        query = "?source=" + urllib.parse.quote(args.source)
    payload = request(base, "GET", "/api/muse-chat/signal" + query)
    has_pending = bool(payload.get("has_pending"))
    if args.quiet:
        print("true" if has_pending else "false")
    else:
        _print(payload, args.pretty)
    return 0 if has_pending else 10


def cmd_pending(args: argparse.Namespace) -> int:
    base = _base_url(args.base)
    params = {"limit": str(args.limit)}
    if args.source:
        params["source"] = args.source
    payload = request(base, "GET", "/api/muse-chat/pending?" + urllib.parse.urlencode(params))
    if args.text_only:
        for item in payload.get("items", []):
            print(f"--- id={item['id']} source={item['source']} turn={item.get('turn_index')}/{item.get('max_turns')}")
            print(item.get("message", ""))
            print()
    else:
        _print(payload, args.pretty)
    return 0 if payload.get("count") else 10


def cmd_reply(args: argparse.Namespace) -> int:
    base = _base_url(args.base)
    text = args.text
    if args.file:
        with open(args.file, "r", encoding="utf-8") as handle:
            text = handle.read()
    if not text or not text.strip():
        _fail("답변이 비어 있습니다. --text 또는 --file 로 답변을 주세요.")
    payload = request(base, "POST", "/api/muse-chat/reply", {"id": args.id, "reply": text.strip()})
    _print(payload, args.pretty)
    if payload.get("already_replied"):
        print("이미 답한 항목입니다. 다음 턴은 만들지 않았습니다.", file=sys.stderr)
    nxt = payload.get("next")
    if nxt:
        print(
            f"다음 턴 큐잉: {nxt.get('turn_index')}/{nxt.get('max_turns')} → {nxt.get('source')}",
            file=sys.stderr,
        )
    return 0


def cmd_feed(args: argparse.Namespace) -> int:
    base = _base_url(args.base)
    payload = request(base, "GET", f"/api/agent-chat/feed?limit={args.limit}")
    if args.text_only:
        for item in payload.get("items", []):
            status = item.get("status")
            who = {"web": "나→뮤즈", "agent-room": "회의→뮤즈", "pickle": "→피클"}.get(item.get("source"), item.get("source"))
            print(f"[{status}] {who} | {item.get('created_at')}")
            print(item.get("message", ""))
            if item.get("reply"):
                print(f"↳ {item['reply']}")
            print()
    else:
        _print(payload, args.pretty)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="AI 비서실 릴레이 클라이언트 (메타 뮤즈용)",
        epilog="공용 키는 환경변수 RELAY_SHARED_KEY 에서만 읽습니다.",
    )
    parser.add_argument("--base", help="릴레이 주소(기본: RELAY_BASE_URL)")
    parser.add_argument("--pretty", action="store_true", help="JSON을 보기 좋게 출력")
    sub = parser.add_subparsers(dest="command", required=True)

    signal = sub.add_parser("signal", help="대기 항목이 있는지만 확인")
    signal.add_argument("--source", help="쉼표 구분(기본 web,agent-room)")
    signal.add_argument("--quiet", action="store_true", help="true/false 만 출력, 있으면 종료코드 0·없으면 10")
    signal.set_defaults(func=cmd_signal)

    pending = sub.add_parser("pending", help="대기 항목 가져오기")
    pending.add_argument("--source", help="쉼표 구분(기본 web,agent-room)")
    pending.add_argument("--limit", type=int, default=20)
    pending.add_argument("--text-only", action="store_true", help="본문만 사람이 읽기 좋게")
    pending.set_defaults(func=cmd_pending)

    reply = sub.add_parser("reply", help="항목에 답변 달기")
    reply.add_argument("--id", required=True)
    reply.add_argument("--text")
    reply.add_argument("--file")
    reply.set_defaults(func=cmd_reply)

    feed = sub.add_parser("feed", help="전체 대화 읽기(읽기 전용)")
    feed.add_argument("--limit", type=int, default=50)
    feed.add_argument("--text-only", action="store_true")
    feed.set_defaults(func=cmd_feed)

    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    started = time.time()
    code = args.func(args)
    if os.environ.get("MUSE_RELAY_DEBUG"):
        print(f"(elapsed {time.time() - started:.2f}s)", file=sys.stderr)
    return code


if __name__ == "__main__":
    sys.exit(main())
