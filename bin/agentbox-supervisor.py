#!/usr/bin/env python3
"""Run one bounded Codex maintenance check. Schedule with launchd; overlapping checks skip."""
import argparse
import datetime
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True, type=Path)
    parser.add_argument('--state', required=True, type=Path)
    parser.add_argument('--codex', required=True, type=Path)
    parser.add_argument('--timeout', type=int, default=1080)
    args = parser.parse_args()
    os.umask(0o077)
    args.state.mkdir(parents=True, exist_ok=True)
    with (args.state / 'monitor.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('Skipped: an Agentbox maintenance check is already running.')
            return 0
        started = datetime.datetime.now(datetime.timezone.utc)
        run = args.state / (started.strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8])
        run.mkdir()
        prompt = (args.repo / 'docs/supervisor-prompt.md').read_text()
        command = [str(args.codex), 'exec', '-C', str(args.repo), '-s', 'danger-full-access',
                   '-c', 'approval_policy="never"', '--json', '--color', 'never',
                   '--output-last-message', str(run / 'report.md'), '-']
        outcome = {'started_at': started.isoformat(), 'run_dir': str(run), 'status': 'running'}
        result_path = args.state / 'last-run.json'
        def save():
            temp = args.state / 'last-run.json.tmp'
            temp.write_text(json.dumps(outcome, indent=2) + '\n')
            temp.replace(result_path)
        save()
        try:
            with (run / 'events.jsonl').open('w') as out, (run / 'stderr.log').open('w') as err:
                process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=out, stderr=err,
                                           start_new_session=True)
                try:
                    process.communicate(prompt.encode(), timeout=args.timeout)
                    outcome.update(status='completed' if process.returncode == 0 else 'failed',
                                   exit_code=process.returncode)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGTERM)
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait()
                    outcome.update(status='timed_out', exit_code=process.returncode)
        except Exception as error:
            outcome.update(status='failed', error=str(error))
        outcome['finished_at'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        save()
        (run / 'result.json').write_text(json.dumps(outcome, indent=2) + '\n')
        print(json.dumps(outcome))
        return 0 if outcome['status'] == 'completed' else 1


if __name__ == '__main__':
    sys.exit(main())
