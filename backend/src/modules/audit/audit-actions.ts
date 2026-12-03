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
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

/** Every kind of thing an AuditLog row may be about. */
export const AUDIT_SUBJECTS = {
  ROUTE: "route",
  USER: "user",
  DEVICE: "device",
} as const;

export type AuditSubject = (typeof AUDIT_SUBJECTS)[keyof typeof AUDIT_SUBJECTS];
