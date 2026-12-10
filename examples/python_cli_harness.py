#!/usr/bin/env python3
"""Minimal host-agnostic Python harness demonstrating SeqLoom stateless CLI integration."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLI = ROOT / "bin" / "seqloom.mjs"


def run_seqloom(args: list[str], stdin_text: str | None = None) -> dict:
    proc = subprocess.run(
        ["node", "--experimental-strip-types", str(CLI), *args],
        input=stdin_text,
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    return json.loads(proc.stdout)


def main() -> None:
    sample_a3m = ">WT\nACDEFG\n>hit1\nACgggDEFG\n>gap\nAC-EFG\n"
    meta = run_seqloom(["inspect", "-", "--format", "a3m", "--json"], stdin_text=sample_a3m)
    stats = run_seqloom(["stats", "-", "--format", "a3m", "--columns", "1-6", "--insertions", "--json"], stdin_text=sample_a3m)
    coord = run_seqloom(["resolve", "-", "--format", "a3m", "--row", "r1", "--col", "3", "--json"], stdin_text=sample_a3m)
    print(json.dumps({"inspect": meta, "col3": stats["columns"][2], "coord": coord}, indent=2))


if __name__ == "__main__":
    main()
