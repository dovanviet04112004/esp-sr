"""The worker's loop: report the machine, take a job or a chain's next step, run it; SIGINT stops after it."""

from __future__ import annotations

import logging
import os
import signal
import subprocess
import sys
import time

import psycopg

from srworker import catalog, config, imports, jobs, packages, release, run_make
from srworker.materialize import MaterializeError, apps_of, dataset_of, materialize
from srworker.storage import LogSink, Measures, client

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
    measures = Measures(client(cfg), cfg.log_bucket, job.id)
    named: list[str] = []

    def write(line: str) -> None:
        sink.write(line)
        measures.read(line)
        if job.makes_release and line.startswith(release.PREFIX):
            named.append(line)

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
        measures.flush()
        return jobs.beat(conn, job.id, sink.chunks, measures.progress) != "CANCELLING"

    if goals[job.goal].dataset:
        try:
            copied = materialize(client(cfg), dataset_of(job.params), cfg.raw_root, sink.write, keep_going, cfg.beat_s)
        except MaterializeError as error:
            sink.write(f"{error}\n")
            sink.flush()
            jobs.finish(conn, job, "FAILED", None, sink.chunks, [], error.reason)
            return True
        if copied is None:
            sink.flush()
            jobs.finish(conn, job, "CANCELLED", None, sink.chunks, [], "CANCELLED")
            return True
    if goals[job.goal].datasets:
        try:
            # The manifests a chain snapshot when it started, each checked against its sha256 (KEHOACH 10.9).
            copied = [
                materialize(client(cfg), folder, cfg.raw_root, sink.write, keep_going, cfg.beat_s, sha)
                for folder, sha in apps_of(job.params)
            ]
        except MaterializeError as error:
            sink.write(f"{error}\n")
            sink.flush()
            jobs.finish(conn, job, "FAILED", None, sink.chunks, [], error.reason)
            return True
        if any(one is None for one in copied):
            sink.flush()
            jobs.finish(conn, job, "CANCELLED", None, sink.chunks, [], "CANCELLED")
            return True
    if goals[job.goal].package:
        try:
            packages.fetch(client(cfg), job.params, cfg.interim_root, sink.write)
        except packages.PackageError as error:
            sink.write(f"{error}\n")
            sink.flush()
            jobs.finish(conn, job, "FAILED", None, sink.chunks, [], error.reason)
            return True
    if goals[job.goal].imports:
        try:
            ready = imports.prepare(client(cfg), job.params, cfg.raw_root, sink.write, cfg.hub, keep_going, cfg.beat_s)
        except imports.ImportCorpusError as error:
            sink.write(f"{error}\n")
            sink.flush()
            jobs.finish(conn, job, "FAILED", None, sink.chunks, [], error.reason)
            return True
        if ready is None:
            sink.flush()
            jobs.finish(conn, job, "CANCELLED", None, sink.chunks, [], "CANCELLED")
            return True
    outcome = run_make.run(argv, cfg.repo_root, os.environ, write, keep_going, cfg.beat_s, cfg.cancel_grace_s)
    sink.flush()
    measures.flush()
    made = sorted(run_make.runs(cfg.repo_root) - before)
    status = "CANCELLED" if outcome.cancelled else "DONE" if outcome.exit_code == 0 else "FAILED"
    reason = None if status == "DONE" else status
    run = run_make.run_made(cfg.repo_root, made) if job.makes_run and status == "DONE" else None
    if job.makes_run and status == "DONE" and run is None:
        status, reason = "FAILED", "RUN_UNCLEAR"
        sink.write(f"the chain takes one new run from this step; it made {len(made)}\n")
        sink.flush()
    if goals[job.goal].imports and status == "DONE":
        try:
            imports.publish(client(cfg), job.params, cfg.interim_root, sink.write)
        except imports.ImportCorpusError as error:
            sink.write(f"{error}\n")
            status, reason = "FAILED", error.reason
        sink.flush()
    if job.makes_release and status == "DONE":
        refused = release.send_declared(cfg.api, named, cfg.repo_root, commit, job.chain_id, sink.write)
        sink.flush()
        if refused:
            status, reason = "FAILED", refused
    ladder = (
        run_make.ladder_rows(job.params, catalog.load_chips(cfg.repo_root))
        if job.makes_ladder and status == "DONE"
        else None
    )
    jobs.finish(conn, job, status, outcome.exit_code, sink.chunks, made, reason, run, ladder)
    log.info("job %s: %s, exit %s, %d new runs", job.id, status, outcome.exit_code, len(made))
    return True


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    try:
        cfg = config.load()
        goals = catalog.load(cfg.repo_root)
        chains = catalog.load_chains(cfg.repo_root, goals)
        models = catalog.load_models(cfg.repo_root)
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
            # A deploy step or a hand edit rewrites the lock between reports; a half-written one keeps the last read.
            try:
                models = catalog.load_models(cfg.repo_root)
            except (OSError, ValueError) as error:
                log.warning("models.lock.json or a meta.json unreadable, the last read stays: %s", error)
            jobs.announce(conn, cfg.name, cfg.gpu, commit, goals, chains, models)
            if not take_one(conn, cfg, goals, commit):
                time.sleep(cfg.poll_s)
    return 0


if __name__ == "__main__":
    sys.exit(main())
