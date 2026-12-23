import type { IMessage, ISystemInfo } from "@/types";
import { timerLabel } from "@/lib/timer";

/*
 * System messages record group changes as data (who did what to whom), so
 * they can be worded for the reader: "You added Grace" rather than your own
 * name. Older or malformed ones fall back to the server's plain text.
 */

const nameOf = (
  person: { _id: string; name: string },
  me: string,
  subject: boolean,
) => (person._id === me ? (subject ? "You" : "you") : person.name || "Someone");

/** "Ada", "Ada and Grace", "Ada, Grace and Linus" */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function describeSystem(
  system: ISystemInfo,
  currentUserId: string,
): string {
  const actor = nameOf(system.actor, currentUserId, true);
  const targets = listNames(
    system.targets.map((t) => nameOf(t, currentUserId, false)),
  );
  const value = system.value ?? "";
  const actorIsMe = system.actor._id === currentUserId;

  switch (system.event) {
    case "group_created":
      // An encrypted group's name isn't in here: the server doesn't know it
      return value ? `${actor} created the group "${value}"` : `${actor} created the group`;
    case "member_added":
      return `${actor} added ${targets}`;
    case "member_joined":
      return `${actor} joined`;
    case "member_left":
      return `${actor} left`;
    case "member_removed":
      return `${actor} removed ${targets}`;
    case "group_renamed":
      return value ? `${actor} renamed the group to "${value}"` : `${actor} renamed the group`;
    case "group_avatar_changed":
      return `${actor} changed the group photo`;
    case "admin_promoted":
      return `${actor} made ${targets} an admin`;
    case "admin_demoted":
      if (
        system.targets.length === 1 &&
        system.targets[0]._id === system.actor._id
      ) {
        return actorIsMe
          ? "You're no longer an admin"
          : `${actor} is no longer an admin`;
      }
      return `${actor} removed ${targets} as admin`;
    case "admin_assigned":
      return actorIsMe ? "You're now an admin" : `${actor} is now an admin`;
    case "timer_changed":
      return value && value !== "0"
        ? `${actor} set messages to disappear after ${timerLabel(Number(value))}`
        : `${actor} turned off disappearing messages`;
    case "encryption_on":
      return `${actor} turned on encryption. Only people in this chat can read messages from here on`;
    case "keys_changed":
      return actorIsMe
        ? "Your security number changed because you started over"
        : `${actor}'s security number changed. They may have started over on a new device`;
    case "random_match": {
      // Worded from the reader's side: whoever isn't you
      const other = actorIsMe ? system.targets[0] : system.actor;
      return `You and ${other?.name || "someone"} were matched at random`;
    }
    default:
      return "";
  }
}

/** The text a system message shows, worded for the current user. */
export function systemText(message: IMessage, currentUserId: string): string {
  return (
    (message.system && describeSystem(message.system, currentUserId)) ||
    message.content
  );
}
