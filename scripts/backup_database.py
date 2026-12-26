"""Encrypted local PostgreSQL backup and restore for the synthetic demo.

The backup command writes a PostgreSQL custom-format dump encrypted with GPG
(either a public-key recipient or a passphrase file). It never writes the
unencrypted dump outside a private temporary directory and refuses to place
backups inside the git repository.

The restore command restores only into an explicitly named, empty database. It
refuses a non-empty target unless that database is recreated fresh, so an
operator cannot silently overwrite the live demo database by accident.

Usage (from backend/):
    uv run python ../scripts/backup_database.py backup \
        --output-dir ~/medicore-backups \
        --passphrase-file ~/.config/medicore/backup-passphrase
    # or asymmetric GPG:
    uv run python ../scripts/backup_database.py backup \
        --recipient <gpg-key-id-or-fingerprint>

    createdb clinical_demo_restore
    uv run python ../scripts/backup_database.py restore \
        --backup ~/medicore-backups/clinical_demo-<timestamp>.dump.gpg \
        --database-url postgresql+asyncpg://app:change-me@localhost:5432/clinical_demo_restore \
        --passphrase-file ~/.config/medicore/backup-passphrase

Environment defaults:
    backup source: BACKUP_DATABASE_URL, then DATABASE_URL
    output dir:    BACKUP_DIR, then ~/medicore-backups
    encryption:    BACKUP_GPG_RECIPIENT or BACKUP_PASSPHRASE_FILE
    restore target: RESTORE_DATABASE_URL (never falls back to DATABASE_URL)
    client tools:  PG_BIN directory, or pg_dump/pg_restore/psql on PATH

No credentials, passphrases, or plaintext dumps are printed or left behind.
This is local/self-managed backup tooling; hosted backup/PITR remains deferred
(B10) and requires a separate decision and provider configuration.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

REPO_ROOT = Path(__file__).resolve().parents[1]

URL_QUERY_ENV = {
    "application_name": "PGAPPNAME",
    "channel_binding": "PGCHANNELBINDING",
    "client_encoding": "PGCLIENTENCODING",
    "connect_timeout": "PGCONNECT_TIMEOUT",
    "gssencmode": "PGGSSENCMODE",
    "options": "PGOPTIONS",
    "requirepeer": "PGREQUIREPEER",
    "sslcompression": "PGSSLCOMPRESSION",
    "sslcert": "PGSSLCERT",
    "sslcrl": "PGSSLCRL",
    "sslcrldir": "PGSSLCRLDIR",
    "sslkey": "PGSSLKEY",
    "sslmode": "PGSSLMODE",
    "sslrootcert": "PGSSLROOTCERT",
    "target_session_attrs": "PGTARGETSESSIONATTRS",
}

EMPTY_DB_QUERY = (
    "SELECT count(*) FROM information_schema.tables "
    "WHERE table_schema NOT IN ('pg_catalog', 'information_schema');"
)
TABLE_COUNT_QUERY = EMPTY_DB_QUERY


class BackupError(RuntimeError):
    """Operator-facing error with no secret material."""


def parse_database_url(value: str) -> dict[str, str]:
    """Convert a PostgreSQL/SQLAlchemy URL into libpq PG* environment values.

    Keeping the values in the subprocess environment avoids exposing passwords
    in ``ps`` output. Unknown query parameters are rejected so TLS options are
    never silently dropped.
    """
    raw = (value or "").strip()
    if "://" not in raw:
        raise BackupError("database URL must be a postgresql:// URL")
    scheme, rest = raw.split("://", 1)
    if not (
        scheme in ("postgresql", "postgres")
        or scheme.startswith(("postgresql+", "postgres+"))
    ):
        raise BackupError(f"unsupported database URL scheme: {scheme or '<empty>'}")
    parsed = urlsplit("postgresql://" + rest)
    if parsed.fragment:
        raise BackupError("database URL must not contain a fragment")
    dbname = unquote(parsed.path.lstrip("/"))
    if not dbname:
        raise BackupError("database URL must include a database name")
    env: dict[str, str] = {}
    if parsed.hostname:
        env["PGHOST"] = parsed.hostname
    elif parsed.netloc:
        raise BackupError("database URL hostname could not be parsed")
    env["PGPORT"] = str(parsed.port or 5432)
    if parsed.username is not None:
        env["PGUSER"] = unquote(parsed.username)
    if parsed.password is not None:
        env["PGPASSWORD"] = unquote(parsed.password)
    env["PGDATABASE"] = dbname
    for key, query_value in parse_qsl(parsed.query, keep_blank_values=True):
        target = URL_QUERY_ENV.get(key)
        if target is None:
            raise BackupError(f"unsupported database URL query parameter: {key}")
        env[target] = query_value
    return env


def _pg_tool(name: str) -> str:
    pg_bin = os.environ.get("PG_BIN")
    if pg_bin:
        candidate = Path(pg_bin) / name
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
        raise BackupError(f"required tool not found in PG_BIN: {name}")
    found = shutil.which(name)
    if not found:
        raise BackupError(
            f"required tool not found: {name} (install PostgreSQL client tools or set PG_BIN)"
        )
    return found


def _system_tool(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise BackupError(f"required tool not found: {name}")
    return found


def _run(
    command: list[str],
    *,
    env: dict[str, str] | None = None,
    input_text: str | None = None,
) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(
            command,
            env=env,
            input=input_text,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError as exc:
        raise BackupError(f"could not execute {Path(command[0]).name}: {exc}") from exc
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        if len(detail) > 2000:
            detail = detail[:2000] + "…"
        raise BackupError(
            f"{Path(command[0]).name} failed (exit {result.returncode})"
            + (f": {detail}" if detail else "")
        )
    return result


def _check_passphrase_file(value: str) -> Path:
    path = Path(value).expanduser().resolve()
    if not path.is_file():
        raise BackupError(f"passphrase file not found: {path}")
    mode = path.stat().st_mode
    if mode & 0o077:
        raise BackupError(
            f"passphrase file {path} must not be readable or writable by group/others "
            "(chmod 600)"
        )
    if path.stat().st_size == 0:
        raise BackupError(f"passphrase file is empty: {path}")
    return path


def _check_output_dir(value: str) -> Path:
    output_dir = Path(value).expanduser().resolve()
    if output_dir.is_relative_to(REPO_ROOT):
        raise BackupError(
            f"backup output directory must be outside the git repository: {output_dir}"
        )
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    if output_dir.stat().st_mode & 0o077:
        # Do not silently chmod an existing shared directory; report it instead.
        raise BackupError(
            f"backup output directory {output_dir} must not be accessible to group/others "
            "(chmod 700)"
        )
    return output_dir


def _unique_output_path(output_dir: Path) -> Path:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    candidate = output_dir / f"clinical_demo-{stamp}.dump.gpg"
    counter = 1
    while candidate.exists():
        candidate = output_dir / f"clinical_demo-{stamp}-{counter}.dump.gpg"
        counter += 1
    return candidate


def _gpg_encrypt(
    plaintext: Path,
    encrypted: Path,
    *,
    recipient: str | None,
    passphrase_file: Path | None,
) -> None:
    gpg = _system_tool("gpg")
    command = [gpg, "--batch", "--yes", "--quiet"]
    if recipient:
        command += [
            "--trust-model",
            "always",
            "--output",
            str(encrypted),
            "--encrypt",
            "--recipient",
            recipient,
            str(plaintext),
        ]
    else:
        assert passphrase_file is not None
        command += [
            "--pinentry-mode",
            "loopback",
            "--passphrase-file",
            str(passphrase_file),
            "--symmetric",
            "--cipher-algo",
            "AES256",
            "--s2k-digest-algo",
            "SHA512",
            "--output",
            str(encrypted),
            str(plaintext),
        ]
    _run(command)


def _gpg_decrypt(encrypted: Path, plaintext: Path, passphrase_file: Path | None) -> None:
    gpg = _system_tool("gpg")
    command = [gpg, "--batch", "--yes", "--quiet"]
    if passphrase_file is not None:
        command += [
            "--pinentry-mode",
            "loopback",
            "--passphrase-file",
            str(passphrase_file),
        ]
    command += ["--output", str(plaintext), "--decrypt", str(encrypted)]
    _run(command)


def _psql_scalar(psql_env: dict[str, str], sql: str) -> str:
    psql = _pg_tool("psql")
    result = _run(
        [psql, "-X", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql],
        env=psql_env,
    )
    return result.stdout.strip()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def command_backup(args: argparse.Namespace) -> int:
    database_url = args.database_url
    if not database_url:
        raise BackupError(
            "no source database: pass --database-url or set BACKUP_DATABASE_URL/DATABASE_URL"
        )
    recipient = (args.recipient or "").strip()
    passphrase_value = args.passphrase_file
    if bool(recipient) == bool(passphrase_value):
        raise BackupError(
            "choose exactly one encryption method: --recipient or --passphrase-file"
        )
    passphrase_file = _check_passphrase_file(passphrase_value) if passphrase_value else None
    pg_env = {**os.environ, **parse_database_url(database_url)}
    output_dir = _check_output_dir(args.output_dir)
    final_path = _unique_output_path(output_dir)
    pg_dump = _pg_tool("pg_dump")

    with tempfile.TemporaryDirectory(prefix="medicore-backup-") as temp_dir:
        temp_root = Path(temp_dir)
        plaintext = temp_root / "dump.pgdump"
        _run(
            [
                pg_dump,
                "--format=custom",
                "--no-owner",
                "--no-acl",
                "--file",
                str(plaintext),
            ],
            env=pg_env,
        )
        if not plaintext.is_file() or plaintext.stat().st_size == 0:
            raise BackupError("pg_dump produced an empty dump")
        plaintext.chmod(0o600)

        encrypted_staging = output_dir / f".{final_path.name}.partial"
        try:
            _gpg_encrypt(
                plaintext,
                encrypted_staging,
                recipient=recipient or None,
                passphrase_file=passphrase_file,
            )
            if not encrypted_staging.is_file() or encrypted_staging.stat().st_size == 0:
                raise BackupError("encryption produced an empty file")
            encrypted_staging.chmod(0o600)
            os.replace(encrypted_staging, final_path)
        finally:
            try:
                encrypted_staging.unlink()
            except FileNotFoundError:
                pass

    mode_label = f"GPG recipient {recipient}" if recipient else "GPG symmetric AES-256"
    print(f"Backup created: {final_path}")
    print(f"Database: {pg_env.get('PGDATABASE', '')}")
    print(f"Encryption: {mode_label}")
    print(f"Size: {final_path.stat().st_size} bytes")
    print(f"SHA-256: {_sha256(final_path)}")
    return 0


def command_restore(args: argparse.Namespace) -> int:
    backup_path = Path(args.backup).expanduser().resolve()
    if not backup_path.is_file():
        raise BackupError(f"backup file not found: {backup_path}")
    if not args.database_url:
        raise BackupError(
            "restore target is required: pass --database-url or set RESTORE_DATABASE_URL "
            "(it never falls back to DATABASE_URL)"
        )
    passphrase_file = (
        _check_passphrase_file(args.passphrase_file) if args.passphrase_file else None
    )
    target_env = {**os.environ, **parse_database_url(args.database_url)}
    target_db = target_env.get("PGDATABASE", "")

    existing_tables = _psql_scalar(target_env, EMPTY_DB_QUERY)
    try:
        table_count = int(existing_tables)
    except ValueError as exc:
        raise BackupError(
            f"could not confirm target database {target_db} is empty: {existing_tables!r}"
        ) from exc
    if table_count != 0:
        raise BackupError(
            f"refusing to restore into non-empty database {target_db} "
            f"({table_count} existing user table(s)); create a fresh empty database"
        )

    pg_restore = _pg_tool("pg_restore")
    with tempfile.TemporaryDirectory(prefix="medicore-restore-") as temp_dir:
        temp_root = Path(temp_dir)
        plaintext = temp_root / "dump.pgdump"
        _gpg_decrypt(backup_path, plaintext, passphrase_file)
        if not plaintext.is_file() or plaintext.stat().st_size == 0:
            raise BackupError("decryption produced an empty dump")
        plaintext.chmod(0o600)
        _run(
            [
                pg_restore,
                "--no-owner",
                "--no-acl",
                "--exit-on-error",
                "--single-transaction",
                "--dbname",
                target_db,
                str(plaintext),
            ],
            env=target_env,
        )

    restored_tables = _psql_scalar(target_env, TABLE_COUNT_QUERY)
    try:
        restored_count = int(restored_tables)
    except ValueError as exc:
        raise BackupError(
            f"could not verify restored table count in {target_db}: {restored_tables!r}"
        ) from exc
    if restored_count <= 0:
        raise BackupError("restore completed but the target database has no user tables")
    try:
        alembic_version = _psql_scalar(
            target_env, "SELECT string_agg(version_num, ',') FROM alembic_version"
        )
    except BackupError:
        alembic_version = "not present"

    print(f"Restored backup: {backup_path}")
    print(f"Database: {target_db}")
    print(f"Tables: {restored_count}")
    print(f"Alembic version: {alembic_version or 'none'}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Encrypted local PostgreSQL backup and empty-database restore (demo).",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    backup = subparsers.add_parser("backup", help="Create an encrypted custom-format dump")
    backup.add_argument(
        "--database-url",
        default=os.environ.get("BACKUP_DATABASE_URL") or os.environ.get("DATABASE_URL"),
        help="source PostgreSQL URL (default: BACKUP_DATABASE_URL, then DATABASE_URL)",
    )
    backup.add_argument(
        "--output-dir",
        default=os.environ.get("BACKUP_DIR") or str(Path.home() / "medicore-backups"),
        help="encrypted backup directory outside the repo (default: BACKUP_DIR or ~/medicore-backups)",
    )
    encryption = backup.add_mutually_exclusive_group()
    encryption.add_argument(
        "--recipient",
        default=os.environ.get("BACKUP_GPG_RECIPIENT"),
        help="GPG public-key recipient/fingerprint (default: BACKUP_GPG_RECIPIENT)",
    )
    encryption.add_argument(
        "--passphrase-file",
        default=os.environ.get("BACKUP_PASSPHRASE_FILE"),
        help="0600 file containing a GPG symmetric passphrase (default: BACKUP_PASSPHRASE_FILE)",
    )
    backup.set_defaults(func=command_backup)

    restore = subparsers.add_parser("restore", help="Restore into a fresh empty database")
    restore.add_argument("--backup", required=True, help="encrypted .dump.gpg file")
    restore.add_argument(
        "--database-url",
        default=os.environ.get("RESTORE_DATABASE_URL"),
        help="explicit empty target PostgreSQL URL (default: RESTORE_DATABASE_URL)",
    )
    restore.add_argument(
        "--passphrase-file",
        default=os.environ.get("BACKUP_PASSPHRASE_FILE"),
        help="0600 passphrase file for a symmetric backup (omit for GPG private-key decryption)",
    )
    restore.set_defaults(func=command_restore)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except BackupError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
