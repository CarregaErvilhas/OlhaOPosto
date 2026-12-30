"""Exec a command with DB_URL set from the selected role variable and privileged URLs stripped.

Usage:
  python run_with_db.py app <command> [args...]
  python run_with_db.py migrate <command> [args...]

Using an execvpe wrapper keeps credentials out of command-line arguments and
guarantees that privileged database URLs are never inherited by child processes.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Mapping, Sequence

MODE_ENV = {
    "app": "DB_APP_URL",
    "migrate": "PANO_DB_MIGRATE_URL",
}
STRIP_VARS = ("PANO_DB_SUPERUSER_URL", "PANO_DB_MIGRATE_URL", "DB_APP_URL")


def build_env(mode: str, environ: Mapping[str, str]) -> dict[str, str]:
    if mode not in MODE_ENV:
        raise ValueError(f"unknown mode {mode!r}; expected one of: {', '.join(sorted(MODE_ENV))}")
    source_var = MODE_ENV[mode]
    url = environ.get(source_var, "").strip()
    if not url:
        raise ValueError(f"{source_var} is required for mode {mode!r}")
    env = dict(environ)
    for var in STRIP_VARS:
        env.pop(var, None)
    env["DB_URL"] = url
    return env


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) < 2:
        print("usage: run_with_db.py <app|migrate> <command> [args...]", file=sys.stderr)
        return 1
    mode, cmd = args[0], args[1:]
    try:
        env = build_env(mode, os.environ)
    except ValueError as err:
        print(f"run_with_db: {err}", file=sys.stderr)
        return 1
    os.execvpe(cmd[0], cmd, env)
    return 0


if __name__ == "__main__":
    sys.exit(main())
