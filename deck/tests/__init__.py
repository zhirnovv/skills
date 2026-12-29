"""Keep every test run out of the user's real archive."""
import atexit
import os
import shutil
import tempfile

_archive = tempfile.mkdtemp(prefix="deck-test-archive-")
os.environ["DECK_ARCHIVE_DIR"] = _archive
atexit.register(shutil.rmtree, _archive, ignore_errors=True)
