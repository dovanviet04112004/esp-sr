-- A capture of a run that had no clock takes its time from a timed capture of the same run (KEHOACH 10.5).
-- AlterEnum
ALTER TYPE "CaptureClock" ADD VALUE 'RUN' BEFORE 'UNKNOWN';
