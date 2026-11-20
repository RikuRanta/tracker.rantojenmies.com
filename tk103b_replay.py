#!/usr/bin/env python3
"""
TK103B SD-card NMEA replay/emulator.

Reads all *.txt files from a directory, parses $GPRMC records and sends them
to a TK103-style TCP server in this format:

imei:<IMEI>,tracker,YYMMDDHHMMSS,,F,HHMMSS.sss,A,lat,N,lon,E,speed,course

Example:
imei:868683020222950,tracker,260715094017,,F,064017.000,A,6014.0782,N,01932.4048,E,4.63,329.09

The NMEA date/time is UTC. The tracker timestamp is generated in the selected
local timezone (default: Europe/Helsinki).
"""

from __future__ import annotations

import argparse
import csv
import socket
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, TextIO
from zoneinfo import ZoneInfo


@dataclass(order=True)
class Record:
    utc_dt: datetime
    source_file: Path
    source_line: int
    utc_time_raw: str
    status: str
    latitude: str
    ns: str
    longitude: str
    ew: str
    speed: str
    course: str


def parse_rmc(line: str, source_file: Path, source_line: int) -> Record | None:
    line = line.strip()

    if not line.startswith("$GPRMC,"):
        return None

    # Checksum is not used here. TK103B logs may contain malformed or
    # inconsistent checksums, while the actual RMC fields remain usable.
    body = line.split("*", 1)[0]
    fields = body.split(",")

    # Minimum fields:
    # 0 $GPRMC
    # 1 UTC time
    # 2 status
    # 3 latitude
    # 4 N/S
    # 5 longitude
    # 6 E/W
    # 7 speed knots
    # 8 course
    # 9 date DDMMYY
    if len(fields) < 10:
        raise ValueError("RMC record has too few fields")

    utc_time_raw = fields[1].strip()
    status = fields[2].strip()
    latitude = fields[3].strip()
    ns = fields[4].strip()
    longitude = fields[5].strip()
    ew = fields[6].strip()
    speed = fields[7].strip() or "0.00"
    course = fields[8].strip() or "0"
    date_raw = fields[9].strip()

    if not utc_time_raw or not date_raw:
        raise ValueError("RMC record is missing time or date")

    # Keep milliseconds from the NMEA sentence for the outgoing packet,
    # but parse only HHMMSS for datetime ordering/conversion.
    hhmmss = utc_time_raw.split(".", 1)[0]
    if len(hhmmss) != 6 or len(date_raw) != 6:
        raise ValueError("Unexpected RMC time/date format")

    dt = datetime.strptime(date_raw + hhmmss, "%d%m%y%H%M%S").replace(
        tzinfo=timezone.utc
    )

    return Record(
        utc_dt=dt,
        source_file=source_file,
        source_line=source_line,
        utc_time_raw=utc_time_raw,
        status=status,
        latitude=latitude,
        ns=ns,
        longitude=longitude,
        ew=ew,
        speed=speed,
        course=course,
    )


def read_records(directory: Path) -> list[Record]:
    records: list[Record] = []

    txt_files = sorted(
        p for p in directory.iterdir()
        if p.is_file() and p.suffix.lower() == ".txt"
    )

    if not txt_files:
        raise RuntimeError(f"No .txt files found in {directory}")

    for path in txt_files:
        with path.open("r", encoding="utf-8", errors="replace") as f:
            for line_no, line in enumerate(f, start=1):
                stripped = line.strip()
                if not stripped:
                    continue

                try:
                    rec = parse_rmc(stripped, path, line_no)
                except ValueError as e:
                    print(
                        f"WARNING: {path.name}:{line_no}: {e}: {stripped[:100]}",
                        file=sys.stderr,
                    )
                    continue

                if rec is not None:
                    records.append(rec)

    # Do not trust filenames for chronological ordering.
    records.sort(key=lambda r: r.utc_dt)
    return records


def make_tracker_packet(record: Record, imei: str, local_tz: ZoneInfo) -> str:
    local_dt = record.utc_dt.astimezone(local_tz)

    # Matches the format seen in the real tracker:
    # 260920171847 = YY MM DD HH MM SS
    tracker_timestamp = local_dt.strftime("%y%m%d%H%M%S")

    return (
        f"imei:{imei},tracker,{tracker_timestamp},,F,"
        f"{record.utc_time_raw},{record.status},"
        f"{record.latitude},{record.ns},"
        f"{record.longitude},{record.ew},"
        f"{record.speed},{record.course}"
    )


def recv_reply(sock: socket.socket, timeout: float) -> str:
    sock.settimeout(timeout)
    data = sock.recv(1024)
    if not data:
        raise ConnectionError("Server closed the connection")
    return data.decode("ascii", errors="replace").strip()


def connect(server: str, port: int, timeout: float) -> socket.socket:
    sock = socket.create_connection((server, port), timeout=timeout)
    sock.settimeout(timeout)
    return sock


def write_audit_row(
    writer: csv.DictWriter,
    log_file: TextIO,
    record: Record,
    imei: str,
    packet: str,
    reply: str,
    result: str,
    local_tz: ZoneInfo,
) -> None:
    writer.writerow({
        "logged_at_utc": datetime.now(timezone.utc).isoformat(),
        "source_file": str(record.source_file),
        "source_line": record.source_line,
        "gps_time_utc": record.utc_dt.isoformat(),
        "tracker_time_local": record.utc_dt.astimezone(local_tz).isoformat(),
        "imei": imei,
        "status": result,
        "server_reply": reply,
        "packet": packet,
    })
    log_file.flush()


def send_records(
    records: Iterable[Record],
    imei: str,
    server: str,
    port: int,
    local_tz: ZoneInfo,
    delay: float,
    timeout: float,
    dry_run: bool,
    skip_invalid_fix: bool,
    audit_writer: csv.DictWriter,
    audit_file: TextIO,
) -> tuple[int, int]:
    sent = 0
    skipped = 0
    sock: socket.socket | None = None

    try:
        for i, record in enumerate(records, start=1):
            if skip_invalid_fix and record.status != "A":
                skipped += 1
                continue

            packet = make_tracker_packet(record, imei, local_tz)

            if dry_run:
                print(packet)
                write_audit_row(
                    audit_writer, audit_file, record, imei, packet,
                    reply="", result="DRY_RUN", local_tz=local_tz
                )
                sent += 1
                continue

            # Reconnect automatically if connection was lost.
            while True:
                try:
                    if sock is None:
                        print(f"Connecting to {server}:{port} ...")
                        sock = connect(server, port, timeout)

                    sock.sendall(packet.encode("ascii"))
                    reply = recv_reply(sock, timeout)

                    if reply != "ON":
                        raise ConnectionError(
                            f"Unexpected server reply: {reply!r}"
                        )

                    sent += 1
                    write_audit_row(
                        audit_writer, audit_file, record, imei, packet,
                        reply=reply, result="SENT", local_tz=local_tz
                    )
                    print(
                        f"[{sent}] {record.source_file.name}:{record.source_line} "
                        f"{record.utc_dt.isoformat()} -> ON"
                    )
                    break

                except (OSError, ConnectionError) as e:
                    print(f"Connection error: {e}", file=sys.stderr)

                    if sock is not None:
                        try:
                            sock.close()
                        except OSError:
                            pass
                        sock = None

                    print("Reconnecting in 2 seconds...", file=sys.stderr)
                    time.sleep(2)

            if delay > 0:
                time.sleep(delay)

    finally:
        if sock is not None:
            try:
                sock.close()
            except OSError:
                pass

    return sent, skipped


def valid_imei(value: str) -> str:
    if not value.isdigit():
        raise argparse.ArgumentTypeError("IMEI must contain digits only")
    if len(value) < 14 or len(value) > 16:
        raise argparse.ArgumentTypeError("IMEI length should be 14-16 digits")
    return value


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Replay TK103B SD-card $GPRMC logs to a tracker TCP server."
    )
    parser.add_argument(
        "-d", "--directory",
        required=True,
        type=Path,
        help=(
            "Directory containing daily .txt files. Relative paths are resolved "
            "from the current working directory, e.g. ./data or ../tracker-data"
        ),
    )
    parser.add_argument(
        "--imei",
        required=True,
        type=valid_imei,
        help="Tracker IMEI, e.g. 868683020222950",
    )
    parser.add_argument(
        "--server",
        required=True,
        help="Tracker server IP address or hostname",
    )
    parser.add_argument(
        "--port",
        required=True,
        type=int,
        help="Tracker server TCP port",
    )
    parser.add_argument(
        "--timezone",
        default="Europe/Helsinki",
        help="Timezone used for tracker timestamp (default: Europe/Helsinki)",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.05,
        help="Delay between records in seconds (default: 0.05)",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=10.0,
        help="Socket timeout in seconds (default: 10)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print generated packets without connecting to server",
    )
    parser.add_argument(
        "--skip-invalid-fix",
        action="store_true",
        help="Skip NMEA records whose status is not A",
    )
    parser.add_argument(
        "--log",
        type=Path,
        default=None,
        help=(
            "CSV audit log path. Default: ./tk103b_replay_YYYYMMDD_HHMMSS.csv"
        ),
    )

    args = parser.parse_args()

    # Resolve relative input paths explicitly from the current working directory.
    args.directory = args.directory.expanduser().resolve()

    if not args.directory.is_dir():
        parser.error(f"Directory does not exist: {args.directory}")

    if not (1 <= args.port <= 65535):
        parser.error("Port must be between 1 and 65535")

    if args.delay < 0:
        parser.error("--delay cannot be negative")

    try:
        local_tz = ZoneInfo(args.timezone)
    except Exception:
        parser.error(f"Unknown timezone: {args.timezone}")

    try:
        records = read_records(args.directory)
    except RuntimeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1

    print(f"Found {len(records)} RMC records.")

    if not records:
        return 0

    print(
        f"Range: {records[0].utc_dt.isoformat()} .. "
        f"{records[-1].utc_dt.isoformat()}"
    )

    log_path = args.log.expanduser() if args.log else Path.cwd() / (
        "tk103b_replay_" + datetime.now().strftime("%Y%m%d_%H%M%S") + ".csv"
    )
    if not log_path.is_absolute():
        log_path = (Path.cwd() / log_path).resolve()
    log_path.parent.mkdir(parents=True, exist_ok=True)

    fieldnames = [
        "logged_at_utc",
        "source_file",
        "source_line",
        "gps_time_utc",
        "tracker_time_local",
        "imei",
        "status",
        "server_reply",
        "packet",
    ]

    print(f"Input directory: {args.directory}")
    print(f"Audit log: {log_path}")

    with log_path.open("w", newline="", encoding="utf-8") as audit_file:
        audit_writer = csv.DictWriter(audit_file, fieldnames=fieldnames)
        audit_writer.writeheader()
        audit_file.flush()

        sent, skipped = send_records(
            records=records,
            imei=args.imei,
            server=args.server,
            port=args.port,
            local_tz=local_tz,
            delay=args.delay,
            timeout=args.timeout,
            dry_run=args.dry_run,
            skip_invalid_fix=args.skip_invalid_fix,
            audit_writer=audit_writer,
            audit_file=audit_file,
        )

    print(f"Done. Sent: {sent}, skipped: {skipped}")
    print(f"Audit log written to: {log_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
