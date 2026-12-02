"""Entry point for `python3 -m vr`: hands off to vr.cli.main when it exists."""
import importlib.util
import sys


def _main():
    if importlib.util.find_spec("vr.cli") is None:
        sys.stderr.write("vr: the CLI (vr/cli.py) is not installed yet\n")
        return 2
    from vr.cli import main
    return main()


if __name__ == "__main__":
    sys.exit(_main())
