/**
 * The slash commands this extension registers.
 *
 * One source for the names: the registration, the usage text and the notices
 * that tell a person which command to run all read them from here, so renaming
 * a command cannot leave a message pointing at the old name.
 */
export const COMMANDS = {
  rooms: "gi-rooms",
  intercom: "gi-intercom",
  id: "gi-intercom-id",
  pool: "gi-intercom-pool",
  alias: "gi-alias",
  handover: "gi-handover",
} as const;

export type CommandName = (typeof COMMANDS)[keyof typeof COMMANDS];
