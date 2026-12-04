"""The worker's loop: report the machine, take a job or a chain's next step, run it; SIGINT stops after it."""

from __future__ import annotations

import logging
import os
import signal
import subprocess
import sys
import time

import psycopg

from srworker import catalog, config, jobs, run_make
from srworker.storage import LogSink

log = logging.getLogger("srworker")


def commit_of(repo) -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
    ).stdout.strip()


def take_one(conn: psycopg.Connection, cfg: config.Config, goals: dict[str, catalog.Goal], commit: str) -> bool:
    """Run one queued job if there is one; False when the table had nothing for this worker."""
    job = jobs.claim(conn, cfg.name, commit, cfg.gpu, list(goals))
    if job is None:
        return False
    log.info("job %s: make %s %s", job.id, job.goal, " ".join(job.params))
    sink = LogSink(cfg, job.id)
    try:
        argv = catalog.argv(goals[job.goal], job.params)
    except catalog.ParamError as error:
        sink.write(f"{error}\n")
        sink.flush()
        jobs.finish(conn, job, "FAILED", None, sink.chunks, [], "PARAMS_INVALID")
        return True
    before = run_make.runs(cfg.repo_root)

    def keep_going() -> bool:
        sink.flush()
        return jobs.beat(conn, job.id, sink.chunks) != "CANCELLING"

    outcome = run_make.run(argv, cfg.repo_root, os.environ, sink.write, keep_going, cfg.beat_s, cfg.cancel_grace_s)
    sink.flush()
    made = sorted(run_make.runs(cfg.repo_root) - before)
    status = "CANCELLED" if outcome.cancelled else "DONE" if outcome.exit_code == 0 else "FAILED"
    reason = None if status == "DONE" else status
    run = run_make.run_made(cfg.repo_root, made) if job.makes_run and status == "DONE" else None
    if job.makes_run and status == "DONE" and run is None:
        status, reason = "FAILED", "RUN_UNCLEAR"
        sink.write(f"the chain takes one new run from this step; it made {len(made)}\n")
        sink.flush()
    jobs.finish(conn, job, status, outcome.exit_code, sink.chunks, made, reason, run)
    log.info("job %s: %s, exit %s, %d new runs", job.id, status, outcome.exit_code, len(made))
    return True


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    try:
        cfg = config.load()
        goals = catalog.load(cfg.repo_root)
        chains = catalog.load_chains(cfg.repo_root, goals)
    except (config.ConfigError, catalog.CatalogueError) as error:
        log.error("%s", error)
        return 2
    stopping = False

    def stop(*_: object) -> None:
        nonlocal stopping
        stopping = True
        log.info("stopping after the job in hand")

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    commit = commit_of(cfg.repo_root)
    with psycopg.connect(cfg.database_url, autocommit=True) as conn:
        log.info("%s at %s, %d goals, %d chains, gpu=%s", cfg.name, commit[:8], len(goals), len(chains), cfg.gpu)
        while not stopping:
            jobs.announce(conn, cfg.name, cfg.gpu, commit, goals, chains)
            if not take_one(conn, cfg, goals, commit):
                time.sleep(cfg.poll_s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
