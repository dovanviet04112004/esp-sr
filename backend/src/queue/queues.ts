/** Every queue of the api and its job names, declared once (KEHOACH 10.2): short work only; training runs from the
 *  job table the worker reads. */
export const QUEUE = {
  notify: "notify",
  rules: "rules",
  transcribe: "transcribe",
  samples: "samples",
  keep: "keep",
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];

/** Every job name; a processor reads it from the job. */
export const JOB = {
  deliver: "deliver",
  sweep: "sweep",
  note: "note",
  realign: "realign",
  check: "check",
  phrase: "phrase",
  retain: "retain",
} as const;

export type JobName = (typeof JOB)[keyof typeof JOB];
