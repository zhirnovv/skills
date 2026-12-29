. "$(dirname "$0")/../lib-fixture-mailer.sh"
PYTHONPATH="$(dirname "$(dirname "$(command -v deck)")")" python3 -c "from deck import context; context.start('.')"
