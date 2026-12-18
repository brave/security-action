import json
import shutil
import subprocess
import sys
import tempfile

from os import environ, path


def find_lock_file_line(lock_file_lines, node_name):
    """1-based line number of a package-lock.json entry for node_name.

    Looks for `"node_name": {` first; when the node is nested under
    node_modules/ and not found directly, retries with the prefix stripped.
    Raises StopIteration when no entry matches.
    """
    search_for = f'"{node_name}": {{'
    try:
        return next(
            lineno for lineno, line in enumerate(lock_file_lines)
            if line.strip() == search_for
        ) + 2
    except StopIteration:
        if not node_name.startswith("node_modules/"):
            raise
        search_for = f'"{node_name[len("node_modules/"):]}": {{'
        return next(
            lineno for lineno, line in enumerate(lock_file_lines)
            if line.strip() == search_for
        ) + 2


def main(_run=subprocess.run, _which=shutil.which, _mkdtemp=tempfile.TemporaryDirectory, _copy=shutil.copy):
    with open(path.join(environ["SCRIPTPATH"], "all_changed_files.txt")) as all_changed_files:
        files = all_changed_files.read()
        changed_lock_files = [
            f for f in files.split("\x00")
            if f.endswith("package-lock.json")
        ]
    # Create temporary directory just for the package-lock.json file
    # without a parent directory containing package.json files. The
    # system temp space (TMPDIR on CI points at the sandboxed audit dir)
    # never contains a stray package.json, unlike the workspace parent.
    with _mkdtemp() as temp_dir:
        temp_file_path = path.join(temp_dir, 'package-lock.json')
        for lock_path in changed_lock_files:
            with open(lock_path) as lock_file:
                lock_file_lines = lock_file.readlines()
            _copy(lock_path, temp_file_path)
            process_output = _run(
                [_which("npm"), "audit", "--package-lock-only", "--json"],
                cwd=temp_dir,
                capture_output=True,
            )
            output = json.loads(process_output.stdout)
            for vulnerability in output["vulnerabilities"].values():
                if not isinstance(vulnerability["via"][0], str):
                    severity = vulnerability["severity"][0].upper()
                    via = vulnerability["via"][0]
                    source = via.get("url", "")
                    node_name = vulnerability["nodes"][0]
                    try:
                        line = find_lock_file_line(lock_file_lines, node_name)
                    except StopIteration:
                        print("Cannot find", f'"{node_name}": {{', vulnerability, file=sys.stderr)
                        raise
                    if source:
                        source = f"<br /><br />See {source}"
                    cwe_raw = via.get("cwe") or [""]
                    # Defensive: some pips return a plain string, not a list.
                    cwe = cwe_raw[0] if isinstance(cwe_raw, list) else cwe_raw
                    rule_id = via.get("name") or via.get("source") or "unknown"
                    comment = f"<!-- Category: security, CWE: {cwe}, Rule: npm-advisory-{rule_id} -->"
                    print(f"{severity}:{lock_path}:{line} {via.get('title')}{source}{comment}")


if __name__ == "__main__":
    main()
