from datetime import timezone
import importlib.util
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile
import unittest

from jinja2 import Environment, StrictUndefined
import yaml


ROOT = Path(__file__).resolve().parents[3]
ANSIBLE = ROOT / "infrastructure/ansible"
TEMPLATES = ("trivy-scan.sh.j2", "trivy-image-scan.sh.j2")


def render_script(name: str, staging: bool = False) -> str:
    variables = yaml.safe_load((ANSIBLE / "group_vars/all.yml").read_text())
    if staging:
        variables.update(yaml.safe_load((ANSIBLE / "group_vars/staging.yml").read_text()))
    environment = Environment(undefined=StrictUndefined)
    environment.filters["quote"] = shlex.quote
    # Resolve the nested group-var references used by these templates.
    for key in ("security_review_data_dir", "trivy_skip_dirs", "trivy_alert_ignore_patterns"):
        value = variables[key]
        if isinstance(value, list):
            variables[key] = [environment.from_string(item).render(variables) for item in value]
        else:
            variables[key] = environment.from_string(value).render(variables)
    return environment.from_string((ANSIBLE / "templates" / name).read_text()).render(variables)


def report(heading: str, total: int = 1) -> str:
    body = "HIGH: ExampleKey (example-key)" if heading.endswith("(secrets)") else "| example-package |"
    return f"\n{heading}\n{'=' * len(heading)}\nTotal: {total} (HIGH: {total}, CRITICAL: 0)\n\n{body}\n"


def emit(output: str, code: int = 5) -> str:
    return f"cat <<'OUT'\n{output}\nOUT\nexit {code}\n"


def write_command(path: Path, body: str) -> None:
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(0o755)


def run_scan(name: str, trivy: str, earlier: str = "", alert_exit: int = 0) -> tuple[list[str], str]:
    """Run a rendered scan with fake commands; return the alerts and the log."""
    with tempfile.TemporaryDirectory() as temporary:
        directory = Path(temporary)
        log = directory / ("trivy-image-scan.log" if "image" in name else "trivy-scan.log")
        rotated = Path(f"{log}.1")
        log.write_text(earlier)
        write_command(directory / "trivy", f'LOG="{log}"\nfor image; do :; done\n{trivy}')
        write_command(directory / "alert",
                      f'printf "%s\\n" "$@" END_OF_ALERT >> "{directory}/alerted"\nexit {alert_exit}\n')
        write_command(directory / "docker", """case "$*" in
  *service=api-blue) echo container-api ;;
  *service=web-blue) echo container-web ;;
  inspect*) echo "image-${4#container-}" ;;
esac
""")
        variables = yaml.safe_load((ANSIBLE / "group_vars/all.yml").read_text())
        script = render_script(name).replace("/usr/bin/trivy", str(directory / "trivy"))
        script = script.replace("/var/log/trivy", temporary)
        script = script.replace(variables["alert_script_path"], str(directory / "alert"))
        script = script.replace("command -v systemd-run", "false")
        subprocess.run(["bash", "-c", script], check=True, timeout=10,
                       env={**os.environ, "PATH": f"{temporary}{os.pathsep}{os.environ['PATH']}"})
        alerted = directory / "alerted"
        alerts = alerted.read_text().split("END_OF_ALERT\n")[:-1] if alerted.exists() else []
        return alerts, (rotated.read_text() if rotated.exists() else "") + log.read_text()


def require_bash_4(test: unittest.TestCase) -> None:
    version = subprocess.run([shutil.which("bash"), "-c", "echo ${BASH_VERSINFO[0]}"],
                             capture_output=True, text=True, check=True, timeout=10)
    if int(version.stdout) < 4:
        test.skipTest("the image scan needs bash 4 or newer")


class TrivyScanContractTests(unittest.TestCase):
    def test_filesystem_scan_alerts(self) -> None:
        excluded = "".join(report(heading) for heading in (
            "backups/example (secrets)", "storage/security-review/example.lock", "x/certs/example (secrets)"))
        normal = report("app/example.lock (pnpm)")
        heading = "/opt/RaspberryPiSystem_002/app/example.lock (pnpm): Total: 1"
        cases = (
            ("findings", emit(normal), "trivy-detection", heading),
            ("clean", emit("", 0), None, ""),
            ("error", emit("failed", 1), "trivy-scan-error", "詳細ログ: "),
            ("excluded", emit(excluded), None, ""),
            ("mixed", emit(excluded + normal), "trivy-detection", heading),
            ("unreadable", emit("HIGH: found"), "trivy-detection", "読み取れませんでした"),
        )
        for case, trivy, kind, expected in cases:
            with self.subTest(case=case):
                alerts, _ = run_scan(TEMPLATES[0], trivy, earlier=report("earlier/old.lock (pnpm)"))
                self.assertEqual(len(alerts), 0 if kind is None else 1)
                if kind:
                    self.assertEqual(alerts[0].splitlines()[0], kind)
                    self.assertIn(expected, alerts[0])
                    self.assertIn("詳細ログ: ", alerts[0])
                    for absent in ("earlier/", "backups/", "security-review", "/certs/", "ExampleKey"):
                        self.assertNotIn(absent, alerts[0])

    def test_image_scan_visits_every_image(self) -> None:
        require_bash_4(self)
        found = emit(report("Python (python-pkg)"))
        for case, api, api_alerts, alert_exit in (
            ("findings", found, 1, 0),
            ("clean", emit("", 0), 0, 0),
            ("error", emit("failed", 1), 1, 0),
            ("alert fails", found, 1, 1),
            ("log renamed", 'mv "$LOG" "$LOG.1"\n' + found, 1, 0),
        ):
            with self.subTest(case=case):
                web = emit(report("app/example (secrets)"))
                alerts, log = run_scan(TEMPLATES[1], f'if [ "$image" = image-api ]; then\n{api}fi\n{web}',
                                       alert_exit=alert_exit)
                self.assertEqual(len(alerts), api_alerts + 1)
                self.assertIn("app/example (secrets): Total: 1", alerts[-1])
                self.assertIn("Trivy image scan completed.", log)

    def test_image_scan_with_findings_is_collected_as_the_latest_run(self) -> None:
        require_bash_4(self)
        spec = importlib.util.spec_from_file_location("collect", ROOT / "scripts/server/security-review/collect.py")
        collector = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(collector)
        scans = yaml.safe_load((ANSIBLE / "group_vars/all.yml").read_text())["security_review_collector_config"]["scans"]
        markers = next(scan for scan in scans if scan["name"] == "trivy-images")
        earlier = f"[2000-01-01T00:00:00] {markers['start']}\nearlier run\n[2000-01-01T00:01:00] {markers['end']}\n"
        _, log = run_scan(TEMPLATES[1], emit(report("Python (python-pkg)")), earlier=earlier)
        latest = collector.latest_completed_scan(
            log.splitlines(keepends=True), markers["start"], markers["end"], timezone.utc)
        self.assertIn("Python (python-pkg)", latest)
        self.assertNotIn("earlier run", latest)

    def test_storage_is_skipped_for_each_target(self) -> None:
        for staging in (False, True):
            with self.subTest(staging=staging):
                script = render_script(TEMPLATES[0], staging)
                target = "/opt/RaspberryPiSystem_002" + ("-staging" if staging else "")
                self.assertIn(f'--skip-dirs "{target}/storage"', script)
                self.assertIn(f'--skip-dirs "{target}/secrets"', script)
                self.assertNotIn(f'--skip-dirs "{target}/storage/security-review"', script)

    def test_timeout_and_exit_code_branches(self) -> None:
        for name in TEMPLATES:
            with self.subTest(template=name):
                script = render_script(name)
                self.assertIn('--timeout "30m"', script)
                # The summary table repeats every target even when clean and floods review material.
                self.assertIn('--table-mode detailed', script)
                findings_code = int(re.search(r"--exit-code (\d+)", script)[1])
                self.assertNotIn(findings_code, (0, 1))
                conditions = re.findall(r"(?:if|elif) (\[\[ \$\{TRIVY_EXIT\} .*?\]\]); then", script)
                self.assertEqual(len(conditions), 2)
                conditions = [re.sub(r'-x "[^"]+"', '-x /bin/sh', item) for item in conditions]
                for code, expected in ((0, "ok"), (findings_code, "findings"), (1, "error"), (2, "error"), (124, "error")):
                    result = subprocess.run(
                        ["bash", "-c", f'TRIVY_EXIT={code}; if {conditions[0]}; then echo findings; '
                         f'elif {conditions[1]}; then echo error; else echo ok; fi'],
                        capture_output=True, text=True, check=True, timeout=10,
                    )
                    self.assertEqual(result.stdout.strip(), expected)
                self.assertIn('"trivy-' + ('image-' if 'image' in name else '') + 'scan-error"', script)

    def test_running_image_lookup_and_guards(self) -> None:
        script = render_script(TEMPLATES[1])
        self.assertIn('for image_type in api web; do', script)
        self.assertIn('for service in "${image_type}-blue" "${image_type}-green" "${image_type}"; do', script)
        self.assertIn('docker ps --quiet --filter "label=com.docker.compose.service=${service}"', script)
        self.assertIn("docker inspect --format '{{.Image}}'", script)
        self.assertNotIn('docker compose', script)
        self.assertNotIn('jq ', script)
        self.assertIn('[[ -z "${image}" || "${image}" == ":" ]]', script)
        self.assertLess(script.index('continue'), script.index('IMAGES+=("${image}")'))
        self.assertIn('${SEEN_IMAGES[${image}]:-}', script)
        self.assertIn('SEEN_IMAGES["${image}"]=1', script)
        self.assertIn('No Docker images found. Skipping image scan.', script)
        self.assertIn('scan_image "${IMAGES[${index}]}" "${IMAGE_TYPES[${index}]}"', script)

    def test_findings_still_alert_when_the_log_rotates_during_the_scan(self) -> None:
        scans = (
            ("trivy-scan.sh.j2", "/usr/bin/trivy", "/var/log/trivy", "trivy-scan.log",
             report("secrets/example (secrets)") + report("app/example.lock (pnpm)"),
             "app/example.lock (pnpm): Total: 1", 5),
            ("package-integrity-scan.sh.j2", "/usr/bin/dpkg", "/var/log/package-integrity",
             "package-integrity-scan.log", "??5??????   /usr/bin/changed",
             "??5??????   /usr/bin/changed", 1),
        )
        for name, command, log_dir, log_name, output, finding, code in scans:
            with self.subTest(template=name), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                log = directory / log_name
                log.write_text("earlier run\n" * 5)
                scanner = directory / "scanner"
                scanner.write_text(f'#!/bin/sh\nmv "{log}" "{log}.1"\n' + emit(output, code))
                alert = directory / "alert"
                alert.write_text(f'#!/bin/sh\nprintf "%s\\n" "$@" > "{directory}/alerted"\n')
                scanner.chmod(0o755)
                alert.chmod(0o755)
                variables = yaml.safe_load((ANSIBLE / "group_vars/all.yml").read_text())
                script = render_script(name).replace(command, str(scanner)).replace(log_dir, temporary)
                script = script.replace(variables["alert_script_path"], str(alert))
                script = script.replace("command -v systemd-run", "false")
                subprocess.run(["bash", "-c", script], check=True, timeout=10)
                self.assertIn(finding, (directory / "alerted").read_text())


if __name__ == "__main__":
    unittest.main()
