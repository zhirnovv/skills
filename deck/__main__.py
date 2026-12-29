"""Entry point for `python3 -m deck`: hands off to deck.cli.main when it exists."""
import importlib.util
import sys


def _main():
    if importlib.util.find_spec("deck.cli") is None:
        sys.stderr.write("deck: the CLI (deck/cli.py) is not installed yet\n")
        return 2
    from deck.cli import main
    return main()


if __name__ == "__main__":
    sys.exit(_main())
