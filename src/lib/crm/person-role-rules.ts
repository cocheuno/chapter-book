import { PERSON_ROLES } from "./constants.ts";

const LISTED = new Set<string>(PERSON_ROLES.map((role) => role.key));

/** Roles to store for a person. A key they already have is kept even when it is no longer on the list. */
export function rolesToSave(requested: readonly string[], current: readonly string[]): string[] {
  const roles = [...new Set(requested.map((key) => key.trim()).filter(Boolean))];
  if (roles.some((key) => !LISTED.has(key) && !current.includes(key))) {
    throw new Error("Choose a role from the list.");
  }
  if (roles.length === 0) throw new Error("Choose at least one role.");
  return roles;
}
