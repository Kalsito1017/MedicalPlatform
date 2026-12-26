"""Local backup/restore script tests.

The CLI tests use fake pg_dump/psql/pg_restore/gpg executables so they run
without PostgreSQL or a real GPG keyring. They verify URL-to-environment
mapping (passwords never appear in argv), encryption wrapping, repository
path refusal, passphrase-file permissions, empty-target enforcement, and the
decrypt/restore/verify sequence. The real encrypted round trip is also exercised
by the runbook proof recorded in docs/DEPLOYMENT.md §9a.
"""
from __future__ import annotations

import importlib.util
import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "backup_database.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("backup_database_script", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


BACKUP = _load_module()


def _write_executable(path: Path, source: str) -> None:
    path.write_text(source, encoding="utf-8")
    path.chmod(0o755)


@pytest.fixture()
def fake_tools(tmp_path: Path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    state_dir = tmp_path / "state"
    state_dir.mkdir()

    _write_executable(
        bin_dir / "pg_dump",
        """#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
state = pathlib.Path(os.environ["FAKE_STATE_DIR"])
(state / "pg_dump.json").write_text(json.dumps({
    "args": args,
    "host": os.environ.get("PGHOST"),
    "port": os.environ.get("PGPORT"),
    "user": os.environ.get("PGUSER"),
    "database": os.environ.get("PGDATABASE"),
    "sslmode": os.environ.get("PGSSLMODE"),
    "channel_binding": os.environ.get("PGCHANNELBINDING"),
    "password_in_env": bool(os.environ.get("PGPASSWORD")),
    "password_in_argv": any("s3cr%40t" in arg or "s3cr@t" in arg for arg in args),
}))
out = pathlib.Path(args[args.index("--file") + 1])
out.write_bytes(("FAKE-CUSTOM-DUMP:" + os.environ.get("PGDATABASE", "")).encode())
""",
    )
    _write_executable(
        bin_dir / "gpg",
        """#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
state = pathlib.Path(os.environ["FAKE_STATE_DIR"])
out = pathlib.Path(args[args.index("--output") + 1])
encrypting = "--encrypt" in args or "--symmetric" in args
if encrypting:
    data = pathlib.Path(args[-1]).read_bytes()
    out.write_bytes(b"ENC:" + data)
    kind = "encrypt"
else:
    data = pathlib.Path(args[-1]).read_bytes()
    if not data.startswith(b"ENC:"):
        sys.stderr.write("not a fake encrypted file\\n")
        sys.exit(2)
    out.write_bytes(data[4:])
    kind = "decrypt"
(state / f"gpg_{kind}.json").write_text(json.dumps({
    "args": args,
    "has_passphrase_file": "--passphrase-file" in args,
}))
""",
    )
    _write_executable(
        bin_dir / "psql",
        """#!/usr/bin/env python3
import os, pathlib, sys
args = sys.argv[1:]
sql = args[args.index("-c") + 1]
state = pathlib.Path(os.environ["FAKE_STATE_DIR"])
if "information_schema.tables" in sql:
    if (state / "nonempty").exists():
        print("2")
    elif (state / "restored.marker").exists():
        print("3")
    else:
        print("0")
elif "alembic_version" in sql:
    print("d5e6f7a8b9c0")
else:
    print("1")
""",
    )
    _write_executable(
        bin_dir / "pg_restore",
        """#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
state = pathlib.Path(os.environ["FAKE_STATE_DIR"])
data = pathlib.Path(args[-1]).read_bytes()
if not data.startswith(b"FAKE-CUSTOM-DUMP:"):
    sys.stderr.write("unexpected restore input\\n")
    sys.exit(2)
(state / "pg_restore.json").write_text(json.dumps({
    "args": args,
    "database": os.environ.get("PGDATABASE"),
    "sslmode": os.environ.get("PGSSLMODE"),
}))
(state / "restored.marker").write_text("ok")
""",
    )

    def run(*args: str, env_extra: dict[str, str] | None = None):
        env = {
            key: value
            for key, value in os.environ.items()
            if not key.startswith(("BACKUP_", "RESTORE_"))
            and key not in {"DATABASE_URL", "PG_BIN"}
        }
        env.update(
            {
                "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
                "PG_BIN": str(bin_dir),
                "FAKE_STATE_DIR": str(state_dir),
            }
        )
        if env_extra:
            env.update(env_extra)
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    return {"run": run, "state": state_dir, "tmp": tmp_path}


def _passphrase_file(tmp_path: Path) -> Path:
    path = tmp_path / "backup-passphrase"
    path.write_text("test-only-backup-passphrase\n", encoding="utf-8")
    path.chmod(0o600)
    return path


def test_parse_database_url_maps_sqlalchemy_url_and_tls_options():
    env = BACKUP.parse_database_url(
        "postgresql+asyncpg://app:s3cr%40t@db.example:6543/clinical_demo"
        "?sslmode=require&channel_binding=require"
    )
    assert env == {
        "PGHOST": "db.example",
        "PGPORT": "6543",
        "PGUSER": "app",
        "PGPASSWORD": "s3cr@t",
        "PGDATABASE": "clinical_demo",
        "PGSSLMODE": "require",
        "PGCHANNELBINDING": "require",
    }
    with pytest.raises(BACKUP.BackupError, match="unsupported database URL scheme"):
        BACKUP.parse_database_url("sqlite:///demo.db")
    with pytest.raises(BACKUP.BackupError, match="unsupported database URL query parameter"):
        BACKUP.parse_database_url("postgresql://app:pw@db.example/demo?unknown=true")
    with pytest.raises(BACKUP.BackupError, match="database name"):
        BACKUP.parse_database_url("postgresql://app:pw@db.example/")


def test_backup_encrypts_outside_repo_and_never_leaks_credentials(fake_tools):
    tmp_path = fake_tools["tmp"]
    passphrase = _passphrase_file(tmp_path)
    output_dir = tmp_path / "backups"
    result = fake_tools["run"](
        "backup",
        "--output-dir",
        str(output_dir),
        "--passphrase-file",
        str(passphrase),
        env_extra={
            "DATABASE_URL": (
                "postgresql+asyncpg://app:s3cr%40t@localhost:5432/clinical_demo"
                "?sslmode=require&channel_binding=require"
            )
        },
    )
    assert result.returncode == 0, result.stderr
    assert "Backup created:" in result.stdout
    assert "s3cr" not in result.stdout + result.stderr
    files = list(output_dir.iterdir())
    assert len(files) == 1
    encrypted = files[0]
    assert encrypted.name.endswith(".dump.gpg")
    assert stat.S_IMODE(output_dir.stat().st_mode) == 0o700
    assert stat.S_IMODE(encrypted.stat().st_mode) == 0o600
    assert encrypted.read_bytes().startswith(b"ENC:FAKE-CUSTOM-DUMP:clinical_demo")
    assert not list(output_dir.glob("*.partial"))
    assert not list(output_dir.glob("*.dump"))

    dump_state = json.loads((fake_tools["state"] / "pg_dump.json").read_text())
    assert dump_state["args"][:5] == [
        "--format=custom",
        "--no-owner",
        "--no-acl",
        "--file",
        dump_state["args"][4],
    ]
    assert dump_state["host"] == "localhost"
    assert dump_state["port"] == "5432"
    assert dump_state["user"] == "app"
    assert dump_state["database"] == "clinical_demo"
    assert dump_state["sslmode"] == "require"
    assert dump_state["channel_binding"] == "require"
    assert dump_state["password_in_env"] is True
    assert dump_state["password_in_argv"] is False
    gpg_state = json.loads((fake_tools["state"] / "gpg_encrypt.json").read_text())
    assert "--symmetric" in gpg_state["args"]
    assert gpg_state["has_passphrase_file"] is True


def test_backup_supports_asymmetric_gpg_recipient(fake_tools):
    output_dir = fake_tools["tmp"] / "asym-backups"
    result = fake_tools["run"](
        "backup",
        "--database-url", "postgresql://app:pw@localhost/clinical_demo",
        "--output-dir", str(output_dir),
        "--recipient", "backup@example.test",
    )
    assert result.returncode == 0, result.stderr
    encrypted = next(output_dir.iterdir())
    assert encrypted.read_bytes().startswith(b"ENC:FAKE-CUSTOM-DUMP:")
    gpg_state = json.loads((fake_tools["state"] / "gpg_encrypt.json").read_text())
    assert "--encrypt" in gpg_state["args"]
    assert gpg_state["args"][gpg_state["args"].index("--recipient") + 1] == "backup@example.test"


def test_backup_refuses_in_repo_output_and_loose_passphrase_file(fake_tools):
    passphrase = _passphrase_file(fake_tools["tmp"])
    url = "postgresql://app:pw@localhost/clinical_demo"
    in_repo = REPO_ROOT / "backups-test-should-not-exist"
    result = fake_tools["run"](
        "backup",
        "--database-url", url,
        "--output-dir", str(in_repo),
        "--passphrase-file", str(passphrase),
    )
    assert result.returncode == 1
    assert "outside the git repository" in result.stderr
    assert not in_repo.exists()
    assert not (fake_tools["state"] / "pg_dump.json").exists()

    passphrase.chmod(0o644)
    result = fake_tools["run"](
        "backup",
        "--database-url", url,
        "--output-dir", str(fake_tools["tmp"] / "loose-backups"),
        "--passphrase-file", str(passphrase),
    )
    assert result.returncode == 1
    assert "chmod 600" in result.stderr
    assert not (fake_tools["state"] / "pg_dump.json").exists()


def test_restore_requires_explicit_empty_target_and_verifies_restore(fake_tools):
    tmp_path = fake_tools["tmp"]
    passphrase = _passphrase_file(tmp_path)
    output_dir = tmp_path / "backups"
    backup = fake_tools["run"](
        "backup",
        "--database-url", "postgresql://app:s3cr%40t@localhost:5432/clinical_demo",
        "--output-dir", str(output_dir),
        "--passphrase-file", str(passphrase),
    )
    assert backup.returncode == 0, backup.stderr
    encrypted = next(output_dir.iterdir())

    missing_target = fake_tools["run"](
        "restore",
        "--backup", str(encrypted),
        "--passphrase-file", str(passphrase),
        env_extra={"DATABASE_URL": "postgresql://app:pw@localhost/clinical_demo"},
    )
    assert missing_target.returncode == 1
    assert "restore target is required" in missing_target.stderr
    assert not (fake_tools["state"] / "pg_restore.json").exists()

    target_url = (
        "postgresql+asyncpg://app:s3cr%40t@localhost:5432/clinical_demo_restore"
        "?sslmode=require"
    )
    (fake_tools["state"] / "nonempty").write_text("x")
    nonempty = fake_tools["run"](
        "restore",
        "--backup", str(encrypted),
        "--database-url", target_url,
        "--passphrase-file", str(passphrase),
    )
    assert nonempty.returncode == 1
    assert "refusing to restore into non-empty database clinical_demo_restore" in nonempty.stderr
    assert not (fake_tools["state"] / "gpg_decrypt.json").exists()
    assert not (fake_tools["state"] / "pg_restore.json").exists()
    (fake_tools["state"] / "nonempty").unlink()

    restored = fake_tools["run"](
        "restore",
        "--backup", str(encrypted),
        "--database-url", target_url,
        "--passphrase-file", str(passphrase),
    )
    assert restored.returncode == 0, restored.stderr
    assert "Database: clinical_demo_restore" in restored.stdout
    assert "Tables: 3" in restored.stdout
    assert "Alembic version: d5e6f7a8b9c0" in restored.stdout
    assert "s3cr" not in restored.stdout + restored.stderr
    restore_state = json.loads((fake_tools["state"] / "pg_restore.json").read_text())
    assert "--no-owner" in restore_state["args"]
    assert "--no-acl" in restore_state["args"]
    assert "--exit-on-error" in restore_state["args"]
    assert "--single-transaction" in restore_state["args"]
    assert restore_state["args"][restore_state["args"].index("--dbname") + 1] == "clinical_demo_restore"
    assert restore_state["database"] == "clinical_demo_restore"
    assert restore_state["sslmode"] == "require"
    decrypt_state = json.loads((fake_tools["state"] / "gpg_decrypt.json").read_text())
    assert decrypt_state["has_passphrase_file"] is True
