#!/usr/bin/env python3
"""Validate and install the pinned Sentinel v0.2 watchdog successor."""
import argparse
import hashlib
import http.client
import io
import ipaddress
import json
import os
import pwd
import shutil
import socket
import stat
import subprocess
import tarfile
import tempfile
import time
from pathlib import Path

BASE = "c886743800a776e05e3c5b8eadd38c4a17ee78d6260ab09a76e576d18676ed2b"
BASE_MANIFEST = "09490d38a3038b32888dd2c198681187c127ad28c4ecf55d74dc62a3a8641373"
PACKAGE = "4dbee633b4fa7058f62406105dcb6029772195d85e7bc47a837629871f14f8c0"
MANIFEST = "f8eba64df965733257ecabd080ae33090dfd071990456d2d44dff98dae5d85c8"
OLD = "/opt/axodus/sentinel-profile-watch-dev-v1-compass-meter-r2-ui-v2-watchdog-continuous-r1"
NEW = OLD + "-manual-r1"
UNIT = "/etc/systemd/system/sentinel-profile-watch-dev-v1.service"
POLICY = "/etc/axodus/sentinel/sentinel-profile-watch-dev-v2.json"
SCOPE = "/etc/axodus/sentinel/compass-public-read-v1.json"
STATE = "/var/lib/axodus/sentinel/sentinel-profile-watch-dev-v1"
SERVICE = Path(UNIT).name
WORKDIR = "trading-core/services/trading-core"
PROFILE = WORKDIR + "/dev/sentinel-profile-watch"
WATCHDOG = PROFILE + "/m30-close-watchdog.mjs"
SERVER = PROFILE + "/server.mjs"
CONTROLLER = PROFILE + "/dev-service-successor-v1.mjs"
DELTA = {f"{PROFILE}/{name}" for name in (
    "dev-service-successor-v1.mjs", "dev-session-r1-ui-successor.mjs", "index.html",
    "m30-close-watchdog.mjs", "manual-public-r1m3.mjs", "profile-watch.mjs",
    "receipt-read-model.mjs", "server.mjs",
)}
CONTINUOUS = "SENTINEL_DEV_INSTALL_CONTINUOUS_V3"
LIMITS = {"requests": 2002, "durationMs": 600000, "shortlist": 1000,
          "closedM30Candles": 50, "retries": 0}
ARCHIVE = Path(__file__).resolve().with_name("SENTINEL-RUN-ANALYSIS-R1.tar.gz")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def p(root, absolute):
    return Path(root) / absolute.lstrip("/")


def json_bytes(value):
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=False) + "\n").encode()


def binding(package, manifest):
    return {"schemaVersion": 1, "packageSha256": package, "manifestSha256": manifest}


def read_regular(file, mode, uid, gid):
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as handle:
        info = os.fstat(handle.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or (stat.S_IMODE(info.st_mode), info.st_uid, info.st_gid) != (mode, uid, gid)
                or info.st_size > 2_000_000):
            raise RuntimeError("TRUSTED_FILE_INVALID")
        return handle.read(2_000_001)


def manifest_entries(data):
    manifest = json.loads(data)
    entries = {entry["path"]: entry for entry in manifest["files"]}
    if manifest["schemaVersion"] != 1 or len(entries) != 36 or len(manifest["files"]) != 36:
        raise RuntimeError("MANIFEST_FILESET_INVALID")
    return entries


def verify_payload(entries, files):
    if entries.keys() != files.keys():
        raise RuntimeError("PAYLOAD_FILESET_MISMATCH")
    for name, data in files.items():
        entry = entries[name]
        if (entry["mode"], entry["sha256"], entry["size"]) != (0o444, sha(data), len(data)):
            raise RuntimeError("PAYLOAD_HASH_MISMATCH")


def verify_archive(data):
    digest = sha(data)
    if digest != PACKAGE:
        raise RuntimeError("PACKAGE_HASH_MISMATCH")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for item in archive:
            if (not item.isfile() or item.name in files or item.name.startswith("/")
                    or any(part in {"", ".", ".."} for part in item.name.split("/"))
                    or (item.mode, item.uid, item.gid) != (0o444, 0, 0)):
                raise RuntimeError("ARCHIVE_MEMBER_INVALID")
            files[item.name] = archive.extractfile(item).read()
    manifest = files.pop("MANIFEST.json", b"")
    if sha(manifest) != MANIFEST:
        raise RuntimeError("MANIFEST_HASH_MISMATCH")
    verify_payload(manifest_entries(manifest), files)
    return manifest, files


def verify_runtime_contract(files):
    """Reject incompatible sealed bytes before touching the host or systemd."""
    problems = []
    watchdog = files[WATCHDOG]
    controller = files[CONTROLLER]
    if (f"export const M30_WATCHDOG_POLICY = '{CONTINUOUS}'".encode() not in watchdog
            or b"PAUSED_AFTER_RESTART" in watchdog):
        problems.append("WATCHDOG_POLICY")
    if controller.count(f"stage: '{NEW}',".encode()) != 1:
        problems.append("STAGE_PATH")
    legacy = controller.split(b"const LEGACY_PACKAGE_SHA256S = Object.freeze([")[-1].split(b"]);")[0]
    if f"'{BASE}'".encode() not in legacy:
        problems.append("C06")
    if problems:
        raise RuntimeError("SEALED_RUNTIME_INCOMPATIBLE:" + ",".join(problems))


def successor_controller(original):
    stage = f"stage: '{OLD}',".encode()
    marker = b"const LEGACY_PACKAGE_SHA256S = Object.freeze([\n"
    if original.count(stage) != 1 or original.count(marker) != 1 or BASE.encode() in original:
        raise RuntimeError("PREDECESSOR_CONTROLLER_CONTRACT_MISMATCH")
    return original.replace(stage, f"stage: '{NEW}',".encode()).replace(
        marker, marker + f"  '{BASE}',\n".encode())


def trusted_directory(directory, uid, gid=None, mode=None):
    info = directory.lstat()
    actual_mode = stat.S_IMODE(info.st_mode)
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or actual_mode & 0o022
            or (gid is not None and info.st_gid != gid)
            or (mode is not None and actual_mode != mode)):
        raise RuntimeError("TRUSTED_DIRECTORY_INVALID")


def verify_stage(stage, uid, gid, package=BASE, manifest_hash=BASE_MANIFEST):
    trusted_directory(stage, uid, gid, 0o755)
    current = json.loads(read_regular(stage / "STAGE-BINDING.json", 0o444, uid, gid))
    data = read_regular(stage / "MANIFEST.json", 0o444, uid, gid)
    if current != binding(package, manifest_hash) or sha(data) != manifest_hash:
        raise RuntimeError("STAGE_BINDING_MISMATCH")
    entries = manifest_entries(data)
    files = {}
    for item in stage.rglob("*"):
        if stat.S_ISDIR(item.lstat().st_mode):
            trusted_directory(item, uid, gid, 0o555)
        elif item.parent != stage or item.name not in {"MANIFEST.json", "STAGE-BINDING.json"}:
            files[item.relative_to(stage).as_posix()] = read_regular(item, 0o444, uid, gid)
    verify_payload(entries, files)
    return files


def sync_dir(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_descriptor(fd, data, mode, uid, gid):
    with os.fdopen(fd, "wb") as handle:
        if os.geteuid() == 0:
            os.fchown(handle.fileno(), uid, gid)
        os.fchmod(handle.fileno(), mode)
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def write_new(file, data, mode, uid, gid):
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    write_descriptor(fd, data, mode, uid, gid)


def replace(file, data, mode, uid, gid):
    fd, tmp = tempfile.mkstemp(prefix=".sentinel-watchdog-", dir=file.parent)
    try:
        write_descriptor(fd, data, mode, uid, gid)
        os.replace(tmp, file)
        sync_dir(file.parent)
    finally:
        Path(tmp).unlink(missing_ok=True)


def remove_stage(stage):
    for directory in stage.rglob("*"):
        if directory.is_dir():
            directory.chmod(0o755)
    shutil.rmtree(stage)
    sync_dir(stage.parent)


def prepare_stage(stage, manifest, files, uid, gid):
    stage.mkdir(mode=0o755)
    try:
        for name, data in files.items():
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            write_new(dest, data, 0o444, uid, gid)
        write_new(stage / "MANIFEST.json", manifest, 0o444, uid, gid)
        write_new(stage / "STAGE-BINDING.json", json_bytes(binding(PACKAGE, MANIFEST)), 0o444, uid, gid)
        nested = sorted((x for x in stage.rglob("*") if x.is_dir()), key=lambda x: -len(x.parts))
        for directory in (*nested, stage):
            if os.geteuid() == 0:
                os.chown(directory, uid, gid)
            directory.chmod(0o755 if directory == stage else 0o555)
            sync_dir(directory)
        sync_dir(stage.parent)
    except BaseException:
        remove_stage(stage)
        raise


def verify_workdir(stage, account):
    # Drop both UID and GID before doing an actual chdir. The probe opens only
    # the entry point as data and neither starts Node nor touches the network.
    script = (
        "import os,sys; "
        "assert (os.geteuid(),os.getegid())==tuple(map(int,sys.argv[2:])); "
        "os.chdir(sys.argv[1]); "
        "open('dev/sentinel-profile-watch/server.mjs','rb').close()"
    )
    uid, gid = (account.pw_uid, account.pw_gid) if account else (os.geteuid(), os.getegid())
    identity = {"user": uid, "group": gid, "extra_groups": []} if account else {}
    try:
        subprocess.run(["/usr/bin/python3", "-IB", "-c", script, str(stage / WORKDIR),
                        str(uid), str(gid)], check=True, capture_output=True, timeout=5, **identity)
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError("WORKING_DIRECTORY_ACCESS_FAILED") from error


def verify_configuration(unit_bytes, policy, scope):
    if (policy.get("packageSha256") != BASE or scope.get("packageSha256") != BASE
            or not policy.get("policyId") or scope.get("sentinelPolicyId") != policy["policyId"]
            or policy.get("schemaVersion") != 2 or policy.get("policyVersion") != CONTINUOUS
            or policy.get("roundBudget") != "UNBOUNDED" or policy.get("expiresAt") is not None
            or policy.get("host") != socket.gethostname() or policy.get("limits") != LIMITS
            or policy.get("enabled") is not True or policy.get("watchdogAllowed") is not True
            or policy.get("route") != "SYSTEMD_IP_ALLOWLIST_BINANCE_FAPI_HTTPS"
            or scope.get("scopeVersion") != "COMPASS_PUBLIC_CLOSED_CANDLES_DEV_V1"
            or scope.get("host") != "fapi.binance.com" or scope.get("enabled") is not True):
        raise RuntimeError("POLICY_SCOPE_BINDING_MISMATCH")
    unit = unit_bytes.decode()
    required = {
        "WorkingDirectory": f"{OLD}/{WORKDIR}",
        "ExecStart": f"/usr/bin/node {OLD}/{SERVER} --systemd-dev-service",
        "ReadOnlyPaths": OLD, "User": "ax-sentinel", "Group": "ax-sentinel",
        "IPAddressDeny": "any", "PrivateNetwork": "no", "ProtectSystem": "strict",
    }
    for key, expected in required.items():
        values = [line.split("=", 1)[1] for line in unit.splitlines() if line.startswith(key + "=")]
        if values != [expected]:
            raise RuntimeError("UNIT_CONTRACT_MISMATCH:" + key)
    allowed = {line.split("=", 1)[1] for line in unit.splitlines() if line.startswith("IPAddressAllow=")}
    expected = {"127.0.0.0/8", "::1/128"}
    for address in policy["routeAddresses"] + policy["resolverAddresses"]:
        ip = ipaddress.ip_address(address)
        expected.add(f"{ip}/{ip.max_prefixlen}")
    if allowed != expected or unit.count(OLD) != 3:
        raise RuntimeError("UNIT_ROUTE_OR_STAGE_CONTRACT_MISMATCH")


def systemctl(*args):
    return subprocess.run(["/usr/bin/systemctl", *args], check=True, capture_output=True,
                          text=True, timeout=15)


UNIT_FIELDS = ("ActiveState", "Result", "MainPID", "WorkingDirectory", "FragmentPath",
               "User", "Group", "NeedDaemonReload", "DropInPaths")


def unit_properties(runner):
    reply = runner("show", SERVICE, *(f"--property={key}" for key in UNIT_FIELDS))
    return dict(line.split("=", 1) for line in reply.stdout.splitlines() if "=" in line)


def read_unit(runner, stage):
    fields = unit_properties(runner)
    expected = {"WorkingDirectory": f"{stage}/{WORKDIR}", "FragmentPath": UNIT,
                "User": "ax-sentinel", "Group": "ax-sentinel", "NeedDaemonReload": "no",
                "DropInPaths": ""}
    if (fields.keys() != set(UNIT_FIELDS) or any(fields[k] != v for k, v in expected.items())
            or fields["ActiveState"] not in {"active", "inactive", "failed"}
            or not fields["MainPID"].isdigit()
            or (int(fields["MainPID"]) > 0) != (fields["ActiveState"] == "active")):
        raise RuntimeError("EFFECTIVE_UNIT_CONTRACT_MISMATCH")
    return fields


def guard_maintenance(initial, root):
    # Leave time for readiness and rollback outside the scheduled close window.
    if not 12 * 60 <= time.time() % 1800 <= 20 * 60:
        raise RuntimeError("M30_MAINTENANCE_WINDOW_UNAVAILABLE")
    if initial["ActiveState"] == "active":
        for lock in ("store/profile-watch-cycle.lock", "shared-public-meter-v1.lock"):
            if os.path.lexists(p(root, STATE) / lock):
                raise RuntimeError("ACTIVE_WRITER_LOCK_PRESENT")


def ready(*, require_manual=True):
    connection = http.client.HTTPConnection("127.0.0.1", 4177, timeout=1)
    try:
        connection.request("GET", "/api/state?profile=M30")
        response = connection.getresponse()
        state = json.loads(response.read(2_000_001))
    finally:
        connection.close()
    if (response.status != 200 or state.get("preflight", {}).get("status") != "PASS"
            or state.get("watchdog", {}).get("policy") != CONTINUOUS
            or state.get("watchdog", {}).get("enabled") is not True
            or require_manual and not isinstance(state.get("manualAnalysis"), dict)):
        raise RuntimeError("SUCCESSOR_READINESS_INVALID")


def wait_ready(probe):
    deadline = time.monotonic() + 8
    while True:
        try:
            return probe()
        except (ConnectionRefusedError, ConnectionResetError, TimeoutError, http.client.RemoteDisconnected):
            if time.monotonic() >= deadline:
                raise RuntimeError("SUCCESSOR_READINESS_TIMEOUT") from None
            time.sleep(0.25)


def audit_c06(root):
    directory = p(root, STATE) / "c06"
    records = {}
    for entry in directory.iterdir():
        info = entry.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16_384:
            raise RuntimeError("C06_STATE_UNVERIFIED")
        records[entry.name] = sha(entry.read_bytes())
    return records


def install(*, root="/", runner=None, probe=None, uid=0, gid=0, archive=None):
    manifest, files = verify_archive(ARCHIVE.read_bytes() if archive is None else archive)
    verify_runtime_contract(files)
    root = Path(root)
    live = root == Path("/")
    if live:
        if os.geteuid() != 0 or runner is not None or probe is not None:
            raise RuntimeError("ADMIN_REQUIRED")
        account = pwd.getpwnam("ax-sentinel")
        uid, gid, policy_gid = 0, 0, account.pw_gid
        runner, probe = systemctl, ready
    else:
        if runner is None or probe is None:
            raise RuntimeError("DISPOSABLE_RUNNER_AND_PROBE_REQUIRED")
        account, policy_gid = None, gid

    old, new = p(root, OLD), p(root, NEW)
    unit, policy_path, scope_path = (p(root, name) for name in (UNIT, POLICY, SCOPE))
    for parent in {d for item in (old, unit, policy_path, scope_path)
                   for d in item.parents if d.is_relative_to(root)}:
        trusted_directory(parent, uid)
    if os.path.lexists(new):
        raise RuntimeError("SUCCESSOR_CONFLICT")
    previous = verify_stage(old, uid, gid)
    if (set(previous) != set(files)
            or {name for name in files if files[name] != previous[name]} != DELTA):
        raise RuntimeError("UNEXPECTED_PAYLOAD_DELTA")
    configs = [(policy_path, 0o440, policy_gid), (scope_path, 0o440, policy_gid), (unit, 0o644, gid)]
    originals = [read_regular(file, mode, uid, group) for file, mode, group in configs]
    policy, scope = map(json.loads, originals[:2])
    verify_configuration(originals[2], policy, scope)
    updated = [json_bytes(dict(policy, packageSha256=PACKAGE)), json_bytes(dict(scope, packageSha256=PACKAGE)),
               originals[2].replace(OLD.encode(), NEW.encode())]
    initial = read_unit(runner, OLD)
    if live:
        guard_maintenance(initial, root)
    c06 = audit_c06(root)
    prepare_stage(new, manifest, files, uid, gid)
    changed = False
    try:
        verify_stage(new, uid, gid, PACKAGE, MANIFEST)
        verify_workdir(new, account)
        if (read_unit(runner, OLD) != initial
                or [read_regular(file, mode, uid, group) for file, mode, group in configs] != originals):
            raise RuntimeError("PREDECESSOR_CHANGED_DURING_STAGE")
        if live:
            guard_maintenance(initial, root)
        runner("stop", SERVICE)
        stopped = read_unit(runner, OLD)
        if stopped["MainPID"] != "0":
            raise RuntimeError("PREDECESSOR_STOP_UNCONFIRMED")
        changed = True
        for (file, mode, group), data in zip(configs, updated, strict=True):
            replace(file, data, mode, uid, group)
        runner("daemon-reload")
        current = read_unit(runner, NEW)
        if initial["Result"] == "start-limit-hit" or current["Result"] == "start-limit-hit":
            runner("reset-failed", SERVICE)
        runner("start", SERVICE)
        wait_ready(probe)
        if read_unit(runner, NEW)["ActiveState"] != "active":
            raise RuntimeError("SUCCESSOR_NOT_ACTIVE")
        return {"status": "SUCCESSOR_READY", "package": PACKAGE}
    except BaseException as cause:
        if not changed:
            remove_stage(new)
            raise
        try:
            failed = unit_properties(runner)
            runner("stop", SERVICE)
            stopped = unit_properties(runner)
            if stopped.get("MainPID") != "0" or stopped.get("ActiveState") not in {"inactive", "failed"}:
                raise RuntimeError("ROLLBACK_STOP_UNCONFIRMED")
            for (file, mode, group), data in zip(configs, originals, strict=True):
                replace(file, data, mode, uid, group)
            runner("daemon-reload")
            restored = read_unit(runner, OLD)
            if restored["MainPID"] != "0":
                raise RuntimeError("ROLLBACK_STOP_UNCONFIRMED")
            if [read_regular(file, mode, uid, group) for file, mode, group in configs] != originals:
                raise RuntimeError("ROLLBACK_CONFIG_UNVERIFIED")
            limit_hit = any(fields.get("Result") == "start-limit-hit" for fields in (failed, stopped, restored))
            if limit_hit:
                runner("reset-failed", SERVICE)
            if audit_c06(root) != c06:
                raise RuntimeError("ROLLBACK_C06_CHANGED_PREDECESSOR_LEFT_STOPPED")
            if initial["ActiveState"] == "active":
                verify_workdir(old, account)
                runner("start", SERVICE)
                wait_ready((lambda: ready(require_manual=False)) if live else probe)
                if read_unit(runner, OLD)["ActiveState"] != "active":
                    raise RuntimeError("ROLLBACK_PREDECESSOR_NOT_ACTIVE")
            remove_stage(new)
        except Exception as rollback_error:
            raise RuntimeError("SUCCESSOR_ROLLBACK_INCOMPLETE:" + str(rollback_error)) from cause
        raise RuntimeError("SUCCESSOR_ROLLED_BACK") from cause


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--validate", action="store_true")
    mode.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        if args.validate:
            _, files = verify_archive(ARCHIVE.read_bytes())
            verify_runtime_contract(files)
            result = {"status": "PACKAGE_VALIDATED", "package": PACKAGE, "manifest": MANIFEST}
        else:
            result = install()
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
        reason = str(error) if type(error) is RuntimeError else type(error).__name__
        print(json.dumps({"status": "BLOCKED", "reason": reason}, sort_keys=True))
        return 2
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
