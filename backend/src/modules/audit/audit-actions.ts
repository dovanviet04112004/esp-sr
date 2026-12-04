/** Every action an AuditLog row may name; a new kind of write adds its line here (KEHOACH 10.5). */
export const AUDIT_ACTIONS = {
  ROUTE_WRITE: "route.write",
  USER_CREATE: "user.create",
  USER_UPDATE: "user.update",
  USER_PASSWORD: "user.password",
  USER_LOCKED: "user.locked",
  OWN_PASSWORD: "auth.password",
  DEVICE_ADD: "device.add",
  DEVICE_ACCEPT: "device.accept",
  DEVICE_UPDATE: "device.update",
  DEVICE_CLAIM_LINK: "device.claim_link",
  DEVICE_CLAIM: "device.claim",
  DEVICE_CAPTURE: "device.capture",
  DEVICE_SET_TIME: "device.set_time",
  DEVICE_SET_CONFIG: "device.set_config",
  DEVICE_SPEAKERS: "device.speakers",
  JOB_CREATE: "job.create",
  JOB_CANCEL: "job.cancel",
  CHAIN_CREATE: "chain.create",
  CHAIN_CANCEL: "chain.cancel",
  CHAIN_VALUES: "chain.values",
  CHAIN_RETRY: "chain.retry",
  COMMAND_SET_CREATE: "command_set.create",
  COMMAND_SET_UPDATE: "command_set.update",
  COMMAND_SET_DELETE: "command_set.delete",
  COMMAND_SET_SEND: "command_set.send",
  RELEASE_UPLOAD: "release.upload",
  RELEASE_PUBLISH: "release.publish",
  RELEASE_OFFER: "release.offer",
  RELEASE_REOFFER: "release.reoffer",
  CAPTURE_DELETE: "capture.delete",
  TRANSCRIPT_EDIT: "transcript.edit",
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

/** Every kind of thing an AuditLog row may be about. */
export const AUDIT_SUBJECTS = {
  ROUTE: "route",
  USER: "user",
  DEVICE: "device",
  COMMAND_SET: "command_set",
  JOB: "job",
  CHAIN: "chain",
  RELEASE: "release",
  CAPTURE: "capture",
} as const;

export type AuditSubject = (typeof AUDIT_SUBJECTS)[keyof typeof AUDIT_SUBJECTS];
