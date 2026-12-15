"""Regression tests for .env credential parsing (sync auth 401 fixes).

Covers the live-reproduced failures: inline comments, `export ` prefixes and
a UTF-8 BOM previously made valid credentials mismatch the registered
deviceKeyHash (HTTP 401) or vanish (exit 1).
"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SYNC_DIR = Path(__file__).resolve().parents[1]
if str(SYNC_DIR) not in sys.path:
    sys.path.insert(0, str(SYNC_DIR))

import sync_attendance as sync  # noqa: E402


class LoadDotenvTests(unittest.TestCase):
    def load(self, content: bytes, env: dict | None = None):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / ".env"
            path.write_bytes(content)
            with mock.patch.dict(os.environ, env or {}, clear=True):
                sync.load_dotenv(path)
                return {
                    key: os.environ.get(key)
                    for key in (
                        "ITI_BACKEND_URL",
                        "ITI_SYNC_DEVICE_ID",
                        "ITI_SYNC_KEY",
                    )
                }

    def test_plain_crlf_and_quoted_values(self):
        got = self.load(
            b'ITI_BACKEND_URL=http://127.0.0.1:8081\r\n'
            b'ITI_SYNC_DEVICE_ID="essl-pc-demo"\r\n'
            b"ITI_SYNC_KEY='abc123'\r\n"
        )
        self.assertEqual(got["ITI_BACKEND_URL"], "http://127.0.0.1:8081")
        self.assertEqual(got["ITI_SYNC_DEVICE_ID"], "essl-pc-demo")
        self.assertEqual(got["ITI_SYNC_KEY"], "abc123")

    def test_inline_comment_is_stripped_from_unquoted_value(self):
        got = self.load(b"ITI_SYNC_KEY=abc123 # college pc key\n")
        self.assertEqual(got["ITI_SYNC_KEY"], "abc123")

    def test_export_prefix_and_bom(self):
        got = self.load(
            b"\xef\xbb\xbfexport ITI_SYNC_DEVICE_ID=essl-pc-demo\n"
            b"export ITI_SYNC_KEY=abc123\n"
        )
        self.assertEqual(got["ITI_SYNC_DEVICE_ID"], "essl-pc-demo")
        self.assertEqual(got["ITI_SYNC_KEY"], "abc123")

    def test_quoted_value_with_inner_padding(self):
        got = self.load(b'ITI_SYNC_KEY = " abc123 "\n')
        self.assertEqual(got["ITI_SYNC_KEY"], "abc123")

    def test_empty_env_var_is_filled_from_dotenv(self):
        got = self.load(b"ITI_SYNC_KEY=from-dotenv\n", env={"ITI_SYNC_KEY": ""})
        self.assertEqual(got["ITI_SYNC_KEY"], "from-dotenv")

    def test_nonempty_env_var_takes_precedence(self):
        got = self.load(
            b"ITI_SYNC_KEY=from-dotenv\n", env={"ITI_SYNC_KEY": "from-env"}
        )
        self.assertEqual(got["ITI_SYNC_KEY"], "from-env")

    def test_comments_and_blank_lines_ignored(self):
        got = self.load(b"# comment\n\nITI_SYNC_DEVICE_ID=essl-pc-demo\n")
        self.assertEqual(got["ITI_SYNC_DEVICE_ID"], "essl-pc-demo")
        self.assertIsNone(got["ITI_SYNC_KEY"])


class BackendConfigTrimTests(unittest.TestCase):
    def test_credentials_are_stripped(self):
        config = sync.BackendConfig(
            base_url=" http://127.0.0.1:8081 ",
            device_id=" essl-pc-demo ",
            key=" abc123 ",
        )
        self.assertEqual(config.device_id, "essl-pc-demo")
        self.assertEqual(config.key, "abc123")
        self.assertEqual(config.base_url, "http://127.0.0.1:8081")


if __name__ == "__main__":
    unittest.main(verbosity=2)
