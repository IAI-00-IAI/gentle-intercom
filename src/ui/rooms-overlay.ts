import type { Component, TUI } from "@earendil-works/pi-tui";
import { Input, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { IntercomClient } from "../broker/client.ts";
import type { RoomAclEntry, RoomEntry, RoomInfo, RoomLevel } from "../types.ts";
import { resolveRoomAcl, roomAclAnnotation, roomAclGrantWarning, type RoomAclResolved } from "../rooms-acl.ts";

export interface RoomComposerEntry {
  kind: "message" | "proposal" | "decision";
  topic?: string;
  text: string;
}

/**
 * What the rooms overlay input means: plain text is a message; `p: topic | text`
 * (or `propose:`) a proposal; `d: topic | text` (or `decide:`) an adopted decision.
 * The topic part is optional: `p: text` proposes `text` with no topic.
 */
export function parseRoomComposerInput(raw: string): RoomComposerEntry | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(p|propose|d|decide):\s*(.*)$/i.exec(trimmed);
  if (!match) {
    return { kind: "message", text: trimmed };
  }
  const kind = match[1]!.toLowerCase().startsWith("p") ? "proposal" : "decision";
  const rest = match[2]!.trim();
  if (!rest) return null;
  const pipe = rest.indexOf("|");
  if (pipe === 0) {
    const text = rest.slice(1).trim();
    return text ? { kind, text } : null;
  }
  if (pipe > 0) {
    const topic = rest.slice(0, pipe).trim();
    const text = rest.slice(pipe + 1).trim();
    if (!text) return null;
    return { kind, ...(topic ? { topic } : {}), text };
  }
  return { kind, text: rest };
}

const ROOM_LEVELS: readonly RoomLevel[] = ["read", "comment", "propose", "decide", "admin"];

export interface RoomAdminCommand {
  action: "grant" | "revoke";
  participant: string;
  level?: RoomLevel;
}

/**
 * Admin commands typed in the room composer: `g: participant level` (or `grant:`)
 * grants, `x: participant` (or `revoke:`) revokes. `acl` alone shows or hides the ACL.
 */
export function parseRoomAdminCommand(raw: string): RoomAdminCommand | null {
  const trimmed = raw.trim();
  const grant = /^(?:g|grant):\s*(\S+)\s+(\S+)$/i.exec(trimmed);
  if (grant) {
    const level = grant[2]!.toLowerCase();
    if (!(ROOM_LEVELS as readonly string[]).includes(level)) return null;
    return { action: "grant", participant: grant[1]!, level: level as RoomLevel };
  }
  const revoke = /^(?:x|revoke):\s*(\S+)$/i.exec(trimmed);
  if (revoke) return { action: "revoke", participant: revoke[1]! };
  return null;
}

function wrapText(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (visibleWidth(`${current} ${word}`) <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function entryLine(entry: RoomEntry): string {
  const entryVia = entry.via ? [entry.via.label, entry.via.device].filter(Boolean).join("/") : "";
  const extras = [
    entry.origin ? `via #${entry.origin.room}` : "",
    entryVia ? `via ${entryVia}` : "",
    entry.topic ? `topic: ${entry.topic}` : "",
    entry.replyTo ? `replyTo: ${entry.replyTo}` : "",
    entry.basis?.length ? `basis: ${entry.basis.join(",")}` : "",
    entry.supersedes ? `supersedes: ${entry.supersedes}` : "",
  ].filter(Boolean).join("; ");
  const from = entry.from.name || entry.from.id;
  return `#${entry.seq} [${entry.kind}] ${from}${extras ? ` (${extras})` : ""}: ${entry.text}`;
}

const VISIBLE_ENTRIES = 12;

export class RoomsOverlay implements Component {
  private tui: TUI;
  private theme: Theme;
  private keybindings: KeybindingsManager;
  private client: IntercomClient;
  private done: (result: { closed: true }) => void;
  private readonly input = new Input();
  private view: "list" | "room" = "list";
  private rooms: RoomInfo[] = [];
  private selected = 0;
  private roomName: string | null = null;
  private entries: RoomEntry[] = [];
  private acl: RoomAclResolved[] | null = null;
  private notice: string | null = null;
  private showAcl = false;
  private joinPrompt = false;
  private scroll = 0;
  private busy = false;
  private error: string | null = null;

  constructor(
    tui: TUI,
    theme: Theme,
    keybindings: KeybindingsManager,
    client: IntercomClient,
    done: (result: { closed: true }) => void,
  ) {
    this.tui = tui;
    this.theme = theme;
    this.keybindings = keybindings;
    this.client = client;
    this.done = done;
    void this.loadRooms();
  }

  invalidate(): void {}

  private async loadRooms(): Promise<void> {
    try {
      const reply = await this.client.roomList();
      if (reply.kind === "list") {
        this.rooms = reply.rooms;
        this.selected = Math.min(this.selected, Math.max(0, this.rooms.length - 1));
        this.error = null;
      } else if (reply.kind === "error") {
        this.error = reply.reason;
      } else if (reply.kind === "ack") {
        this.error = reply.reason ?? "room list failed";
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.tui.requestRender();
  }

  private async submitJoin(): Promise<void> {
    const name = this.input.getValue().trim();
    if (!name || this.busy) return;
    this.busy = true;
    this.error = null;
    this.tui.requestRender();
    try {
      const reply = await this.client.roomJoin(name);
      if (reply.kind === "ack" && reply.ok) {
        this.joinPrompt = false;
        this.input.setValue("");
        await this.loadRooms();
        await this.openRoom(name);
      } else if (reply.kind === "ack") {
        this.error = `${reply.reason ?? "refused"}${reply.code ? ` (${reply.code})` : ""}`;
      } else if (reply.kind === "error") {
        this.error = `${reply.reason} (${reply.code})`;
      } else {
        this.error = "unexpected join reply";
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.busy = false;
    this.tui.requestRender();
  }

  private async openRoom(name: string): Promise<void> {
    this.roomName = name;
    this.view = "room";
    this.scroll = 0;
    this.showAcl = false;
    this.acl = null;
    await this.loadEntries();
  }

  private async resolveAcl(acl: RoomAclEntry[]): Promise<RoomAclResolved[]> {
    const sessions = typeof this.client.listSessions === "function"
      ? await this.client.listSessions().catch(() => null)
      : null;
    return resolveRoomAcl(acl, sessions);
  }

  private async loadAcl(): Promise<void> {
    if (!this.roomName) return;
    try {
      const reply = await this.client.roomAcl(this.roomName, "list");
      if (reply.kind === "acl") {
        this.acl = await this.resolveAcl(reply.acl);
        this.error = null;
      } else if (reply.kind === "error") {
        this.error = reply.reason;
      } else if (reply.kind === "ack") {
        this.error = reply.reason ?? "acl failed";
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.tui.requestRender();
  }

  private async loadEntries(): Promise<void> {
    if (!this.roomName) return;
    try {
      const reply = await this.client.roomRead(this.roomName, { limit: 200 });
      if (reply.kind === "entries") {
        this.entries = reply.entries;
        this.scroll = Math.max(0, this.entries.length - VISIBLE_ENTRIES);
        this.error = null;
      } else if (reply.kind === "error") {
        this.error = reply.reason;
      } else if (reply.kind === "ack") {
        this.error = reply.reason ?? "read failed";
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.tui.requestRender();
  }

  private async sendFromInput(): Promise<void> {
    if (!this.roomName || this.busy) return;
    const raw = this.input.getValue();
    if (raw.trim().toLowerCase() === "leave") {
      this.busy = true;
      this.error = null;
      this.tui.requestRender();
      try {
        const reply = await this.client.roomLeave(this.roomName);
        if (reply.kind === "ack" && reply.ok) {
          this.view = "list";
          this.roomName = null;
          this.entries = [];
          this.acl = null;
          this.showAcl = false;
          this.input.setValue("");
          await this.loadRooms();
        } else if (reply.kind === "ack") {
          this.error = `${reply.reason ?? "refused"}${reply.code ? ` (${reply.code})` : ""}`;
        } else if (reply.kind === "error") {
          this.error = `${reply.reason} (${reply.code})`;
        } else {
          this.error = "unexpected leave reply";
        }
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      }
      this.busy = false;
      this.tui.requestRender();
      return;
    }
    if (raw.trim().toLowerCase() === "acl") {
      this.showAcl = !this.showAcl;
      this.input.setValue("");
      if (this.showAcl) await this.loadAcl();
      this.tui.requestRender();
      return;
    }
    const admin = parseRoomAdminCommand(raw);
    if (admin) {
      this.busy = true;
      this.error = null;
      this.tui.requestRender();
      try {
        const reply = await this.client.roomAcl(this.roomName, admin.action, {
          participant: admin.participant,
          ...(admin.level ? { level: admin.level } : {}),
        });
        if (reply.kind === "acl") {
          this.acl = await this.resolveAcl(reply.acl);
          this.showAcl = true;
          this.input.setValue("");
          this.notice = null;
          if (admin.action === "grant" && typeof this.client.listSessions === "function") {
            const sessions = await this.client.listSessions().catch(() => null);
            this.notice = roomAclGrantWarning(admin.participant, sessions) ?? null;
          }
        } else if (reply.kind === "error") {
          this.error = `${reply.reason} (${reply.code})`;
        } else if (reply.kind === "ack") {
          this.error = `${reply.reason ?? "refused"}${reply.code ? ` (${reply.code})` : ""}`;
        } else {
          this.error = "unexpected acl reply";
        }
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      }
      this.busy = false;
      this.tui.requestRender();
      return;
    }
    const parsed = parseRoomComposerInput(raw);
    if (!parsed) return;
    this.busy = true;
    this.error = null;
    this.tui.requestRender();
    try {
      const reply = await this.client.roomPost(this.roomName, {
        entryId: crypto.randomUUID(),
        kind: parsed.kind,
        text: parsed.text,
        ...(parsed.topic ? { topic: parsed.topic } : {}),
      });
      if (reply.kind === "ack" && reply.ok) {
        this.input.setValue("");
        await this.loadEntries();
      } else if (reply.kind === "ack") {
        this.error = `${reply.reason ?? "refused"}${reply.code ? ` (${reply.code})` : ""}`;
      } else if (reply.kind === "error") {
        this.error = `${reply.reason} (${reply.code})`;
      } else {
        this.error = "unexpected room reply";
      }
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.busy = false;
    this.tui.requestRender();
  }

  handleInput(data: string): void {
    if (this.busy) return;
    if (this.view === "list") {
      if (this.joinPrompt) {
        if (this.keybindings.matches(data, "tui.select.cancel")) {
          this.joinPrompt = false;
          this.input.setValue("");
          this.error = null;
          this.tui.requestRender();
          return;
        }
        if (this.keybindings.matches(data, "tui.select.confirm") || data === "\r") {
          void this.submitJoin();
          return;
        }
        this.input.handleInput(data);
        this.tui.requestRender();
        return;
      }
      if (this.keybindings.matches(data, "tui.select.cancel")) {
        this.done({ closed: true });
        return;
      }
      if (this.keybindings.matches(data, "tui.select.up")) {
        this.selected = Math.max(0, this.selected - 1);
        this.tui.requestRender();
        return;
      }
      if (this.keybindings.matches(data, "tui.select.down")) {
        this.selected = Math.min(Math.max(0, this.rooms.length - 1), this.selected + 1);
        this.tui.requestRender();
        return;
      }
      if (data === "n") {
        this.joinPrompt = true;
        this.error = null;
        this.input.setValue("");
        this.tui.requestRender();
        return;
      }
      if (this.keybindings.matches(data, "tui.select.confirm") || data === "\r") {
        const room = this.rooms[this.selected];
        if (room) void this.openRoom(room.room);
      }
      return;
    }
    // room view
    if (this.keybindings.matches(data, "tui.select.cancel")) {
      this.view = "list";
      this.roomName = null;
      this.entries = [];
      this.input.setValue("");
      void this.loadRooms();
      return;
    }
    if (this.keybindings.matches(data, "tui.select.up")) {
      this.scroll = Math.max(0, this.scroll - 1);
      this.tui.requestRender();
      return;
    }
    if (this.keybindings.matches(data, "tui.select.down")) {
      this.scroll = Math.min(Math.max(0, this.entries.length - VISIBLE_ENTRIES), this.scroll + 1);
      this.tui.requestRender();
      return;
    }
    if (this.keybindings.matches(data, "tui.select.confirm") || data === "\r") {
      void this.sendFromInput();
      return;
    }
    this.input.handleInput(data);
    this.tui.requestRender();
  }

  render(width: number): string[] {
    const innerWidth = Math.max(1, Math.min(width, 96));
    if (innerWidth === 1) return [this.theme.fg("accent", "│")];
    const contentWidth = Math.max(0, innerWidth - 2);
    const border = (text: string) => this.theme.fg("accent", text);
    const row = (text = "") => {
      const clipped = truncateToWidth(text, contentWidth, "", true);
      return `${border("│")}${clipped}${" ".repeat(Math.max(0, contentWidth - visibleWidth(clipped)))}${border("│")}`;
    };
    const lines: string[] = [];
    lines.push(border(`╭${"─".repeat(contentWidth)}╮`));
    if (this.view === "list") {
      lines.push(row(this.theme.bold(" Rooms")));
      lines.push(row(this.theme.fg("dim", " ↑/↓ select • Enter open • n join or create • Esc close")));
      lines.push(border(`├${"─".repeat(contentWidth)}┤`));
      if (this.rooms.length === 0) {
        lines.push(row(this.theme.fg("dim", " No rooms granted to this session. Press n to join or create one.")));
      } else {
        this.rooms.forEach((room, index) => {
          const marker = index === this.selected ? ">" : " ";
          lines.push(row(` ${marker} #${room.room} (${room.members} member${room.members === 1 ? "" : "s"}, last seq ${room.lastSeq})`));
        });
      }
      if (this.joinPrompt) {
        if (this.error) lines.push(row(this.theme.fg("error", ` ${this.error}`)));
        lines.push(border(`├${"─".repeat(contentWidth)}┤`));
        const inputLine = ` join/create room: ${this.input.render(Math.max(1, contentWidth - 20))[0] ?? ""}`;
        lines.push(row(this.busy ? this.theme.fg("dim", " Joining...") : inputLine));
      }
    } else {
      lines.push(row(this.theme.bold(` #${this.roomName ?? ""}${this.showAcl ? " — ACL" : ""}`)));
      lines.push(row(this.theme.fg("dim", " ↑/↓ scroll • Esc back • Enter send • p: propose • d: decide")));
      lines.push(row(this.theme.fg("dim", " composer: g: participant level • x: participant • acl • leave (leave the room)")));
      lines.push(border(`├${"─".repeat(contentWidth)}┤`));
      if (this.showAcl) {
        if (!this.acl) lines.push(row(this.theme.fg("dim", " loading ACL...")));
        else if (this.acl.length === 0) lines.push(row(this.theme.fg("dim", " (empty ACL)")));
        else for (const item of this.acl) lines.push(row(` ${item.participant}: ${item.level} ${roomAclAnnotation(item)}`));
      } else {
        const slice = this.entries.slice(this.scroll, this.scroll + VISIBLE_ENTRIES);
        if (slice.length === 0) lines.push(row(this.theme.fg("dim", " (no entries)")));
        for (const entry of slice) {
          for (const chunk of wrapText(entryLine(entry), Math.max(1, contentWidth - 1))) {
            lines.push(row(` ${chunk}`));
          }
        }
      }
      if (this.error) lines.push(row(this.theme.fg("error", ` ${this.error}`)));
      if (this.notice) lines.push(row(this.theme.fg("dim", ` warning: ${this.notice}`)));
      lines.push(border(`├${"─".repeat(contentWidth)}┤`));
      const inputLine = ` ${this.input.render(Math.max(1, contentWidth - 1))[0] ?? ""}`;
      lines.push(row(this.busy ? this.theme.fg("dim", " Sending...") : inputLine));
    }
    lines.push(border(`╰${"─".repeat(contentWidth)}╯`));
    return lines;
  }
}
