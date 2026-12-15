"""The worker's loop: report the machine, take a job or a chain's next step, run it (KEHOACH 4.12). SIGINT stops after
the job in hand; a second one, or SIGTERM, puts that job back in the queue and stops. A repo moved to another commit
starts the worker anew."""

from __future__ import annotations

import logging
import os
import signal
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from minio import Minio

from srworker import catalog, config, imports, jobs, packages, release, run_make
from srworker.materialize import MaterializeError, apps_of, dataset_of, materialize
from srworker.storage import STORE_ERRORS, LogSink, Measures, client

log = logging.getLogger("srworker")


@dataclass
class Stop:
    """What the signals asked for: to end once the job in hand is done, or now, giving that job back."""

    after_job: bool = False
    now: bool = False
    job_in_hand: bool = False

    def waiting(self) -> bool:
        """Whether to wait for a web that does not answer: always with a job to report, else until asked to stop."""
        return not self.now and (self.job_in_hand or not self.after_job)


def commit_of(repo) -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
    ).stdout.strip()


def prepare(
    cfg: config.Config,
    goal: catalog.Goal,
    params: list[str],
    store: Minio,
    write: Callable[[str], None],
    keep_going: Callable[[], bool],
) -> bool:
    """Put what the goal reads where its make looks: a dataset, the datasets a chain snapshot, a package, an import.
    False when keep_going stopped it."""
    if goal.dataset and materialize(store, dataset_of(params), cfg.raw_root, write, keep_going, cfg.beat_s) is None:
        return False
    if goal.datasets:
        # The manifests a chain snapshot when it started, each checked against its sha256 (KEHOACH 10.9).
        for folder, sha in apps_of(params):
            if materialize(store, folder, cfg.raw_root, write, keep_going, cfg.beat_s, sha) is None:
                return False
    if goal.package:
        packages.fetch(store, params, cfg.interim_root, write)
    if goal.imports:
        return imports.prepare(store, params, cfg.raw_root, write, cfg.hub, keep_going, cfg.beat_s) is not None
    return True


def take_one(table: jobs.Table, cfg: config.Config, goals: dict[str, catalog.Goal], commit: str, stop: Stop) -> bool:
    """Run one queued job if there is one; False when the table had nothing for this worker."""
    job = table(jobs.claim, cfg.name, commit, cfg.gpu, list(goals))
    if job is None:
        return False
    stop.job_in_hand = True
    try:
        run_job(table, cfg, goals[job.goal], job, commit, stop)
    finally:
        stop.job_in_hand = False
    return True


def run_job(
    table: jobs.Table, cfg: config.Config, goal: catalog.Goal, job: jobs.Claimed, commit: str, stop: Stop
) -> None:
    """Prepare a claimed job, run its make and record how it ended, or give it back when the worker must stop."""
    store = client(cfg)
    sink = LogSink(cfg, job.id, chunks=job.chunks)
    measures = Measures(store, cfg.log_bucket, job.id)
    named: list[str] = []
    before = run_make.runs(cfg.repo_root)
    params = job.params
    if goal.resumes and job.resume_from:
        if (Path(job.resume_from) / goal.resumes).is_file():
            params = [*params, f"{catalog.RESUME}={job.resume_from}"]
            measures.go_on()
            sink.write(f"going on from what {job.resume_from} saved before it was stopped\n")
        else:
            sink.write(f"{job.resume_from} holds no saved state on this machine: starting from the beginning\n")
    log.info("job %s: make %s %s", job.id, job.goal, " ".join(params))

    def made_so_far() -> list[str]:
        return sorted(run_make.runs(cfg.repo_root) - before)

    def saved() -> str | None:
        return run_make.run_saved(cfg.repo_root, made_so_far(), goal.resumes) if goal.resumes else None

    def write(line: str) -> None:
        sink.write(line)
        measures.read(line)
        if job.makes_release and line.startswith(release.PREFIX):
            named.append(line)

    def keep_going() -> bool:
        sink.flush()
        measures.flush()
        try:
            return not stop.now and table(jobs.beat, job.id, sink.chunks, measures.progress, saved()) != "CANCELLING"
        except jobs.GONE:
            # Raised only once this worker must stop: the make is interrupted all the same, to save what it has.
            return False

    def end(status: str, reason: str | None, exit_code: int | None = None, run: str | None = None, ladder=None) -> None:
        sink.drain(cfg.poll_s, stop.waiting)
        made = made_so_far()
        table(jobs.finish, job, status, exit_code, sink.chunks, made, reason, run, ladder, saved())
        log.info("job %s: %s, exit %s, %d new runs", job.id, status, exit_code, len(made))

    def interrupted(exit_code: int | None = None) -> None:
        if stop.now:
            sink.write("this machine is stopping: the job goes back to the queue\n")
            sink.flush()
            if table(jobs.hand_back, job, sink.chunks, saved()):
                log.info("job %s: back in the queue", job.id)
                return
        end("CANCELLED", "CANCELLED", exit_code)

    try:
        argv = catalog.argv(goal, params)
        if not prepare(cfg, goal, job.params, store, sink.write, keep_going):
            interrupted()
            return
    except catalog.ParamError as error:
        sink.write(f"{error}\n")
        end("FAILED", "PARAMS_INVALID")
        return
    except (MaterializeError, packages.PackageError, imports.ImportCorpusError) as error:
        sink.write(f"{error}\n")
        end("FAILED", error.reason)
        return
    except STORE_ERRORS as error:
        sink.write(f"what the job reads could not be fetched from the web's store: {error}\n")
        end("FAILED", "STORE_LOST")
        return
    outcome = run_make.run(argv, cfg.repo_root, os.environ, write, keep_going, cfg.beat_s, cfg.cancel_grace_s)
    measures.flush()
    if outcome.cancelled:
        interrupted(outcome.exit_code)
        return
    if outcome.exit_code != 0:
        end("FAILED", "FAILED", outcome.exit_code)
        return
    run = None
    if job.makes_run:
        made = made_so_far()
        run = catalog.resumed(goal, params) or run_make.run_made(cfg.repo_root, made)
        if run is None:
            sink.write(f"the chain takes one new run from this step; it made {len(made)}\n")
            end("FAILED", "RUN_UNCLEAR", outcome.exit_code)
            return
    if goal.imports:
        try:
            imports.publish(store, job.params, cfg.interim_root, sink.write)
        except imports.ImportCorpusError as error:
            sink.write(f"{error}\n")
            end("FAILED", error.reason, outcome.exit_code)
            return
        except STORE_ERRORS as error:
            sink.write(f"the screening table did not reach the web's store: {error}\n")
            end("FAILED", "STORE_LOST", outcome.exit_code)
            return
    if job.makes_release:
        refused = release.send_declared(cfg.api, named, cfg.repo_root, commit, job.chain_id, sink.write)
        if refused:
            end("FAILED", refused, outcome.exit_code, run)
            return
    ladder = run_make.ladder_rows(job.params, catalog.load_chips(cfg.repo_root)) if job.makes_ladder else None
    end("DONE", None, outcome.exit_code, run, ladder)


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
    stop = Stop()

    def asked(signum: int, _frame: object) -> None:
        stop.now = signum == signal.SIGTERM or stop.after_job
        stop.after_job = True
        log.info("stopping now, a job in hand goes back to the queue" if stop.now else "stopping after the job in hand")

    signal.signal(signal.SIGINT, asked)
    signal.signal(signal.SIGTERM, asked)
    commit = commit_of(cfg.repo_root)
    table = jobs.Table(cfg.database_url, cfg.poll_s, stop.waiting)
    log.info("%s at %s, %d goals, %d chains, gpu=%s", cfg.name, commit[:8], len(goals), len(chains), cfg.gpu)
    try:
        while not stop.after_job:
            if commit_of(cfg.repo_root) != commit:
                log.info("the repo moved to another commit: starting again on its code")
                table.close()
                os.execv(sys.executable, [sys.executable, "-m", "srworker"])
            # A deploy step or a hand edit rewrites the lock between reports; a half-written one keeps the last read.
            try:
                models = catalog.load_models(cfg.repo_root)
            except (OSError, ValueError) as error:
                log.warning("models.lock.json or a meta.json unreadable, the last read stays: %s", error)
            table(jobs.announce, cfg.name, cfg.gpu, commit, goals, chains, models)
            if not take_one(table, cfg, goals, commit, stop):
                time.sleep(cfg.poll_s)
    except jobs.GONE:
        # Told to stop with the web out of reach: the web learns the rest from the silence.
        if not stop.after_job:
            raise
    finally:
        table.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
