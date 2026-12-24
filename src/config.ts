import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { hostname } from "os";
import { getIntercomDirPath } from "./broker/paths.ts";
import { readPeerLevels, type PeerLevelEntry } from "./broker/peer-levels.ts";
import { defaultMachineName } from "./cross-machine-envelope.ts";
import { envRenamed } from "./env-compat.ts";

const DEFAULT_ASK_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_ASK_WAIT_MS = 30 * 1000;
const DEFAULT_BROKER_IDLE_SHUTDOWN_MS = 5000;
const BROKER_IDLE_SHUTDOWN_MS_ENV = "GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS";
const INTERCOM_SCOPE_ID_ENV = "GENTLE_INTERCOM_SCOPE_ID";
const LEGACY_INTERCOM_SCOPE_ID_ENV = "PI_INTERCOM_SCOPE_ID";
const ASK_TIMEOUT_MS_ENV = "GENTLE_INTERCOM_ASK_TIMEOUT_MS";
const LEGACY_ASK_TIMEOUT_MS_ENV = "PI_INTERCOM_ASK_TIMEOUT_MS";
const ASK_WAIT_MS_ENV = "GENTLE_INTERCOM_ASK_WAIT_MS";
const LEGACY_ASK_WAIT_MS_ENV = "PI_INTERCOM_ASK_WAIT_MS";

export function getAskTimeoutMs(): number {
  const raw = envRenamed(ASK_TIMEOUT_MS_ENV, LEGACY_ASK_TIMEOUT_MS_ENV);
  if (raw === undefined || raw === "") {
    return DEFAULT_ASK_TIMEOUT_MS;
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${ASK_TIMEOUT_MS_ENV} must be a positive integer number of milliseconds`);
  }
  return value;
}

/** How long `ask` waits for a prompt reply before deferring it to the background. */
export function getAskWaitMs(): number {
  const raw = envRenamed(ASK_WAIT_MS_ENV, LEGACY_ASK_WAIT_MS_ENV);
  if (raw === undefined || raw === "") {
    return DEFAULT_ASK_WAIT_MS;
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${ASK_WAIT_MS_ENV} must be a positive integer number of milliseconds`);
  }
  return value;
}

/**
 * How long the broker stays up with no connected sessions before shutting down.
 *
 * Default 5s. A client that spawns the broker on demand (e.g. a companion daemon) can
 * set GENTLE_INTERCOM_BROKER_IDLE_SHUTDOWN_MS to keep the broker alive between requests.
 */
export function getBrokerIdleShutdownMs(): number {
  const raw = process.env[BROKER_IDLE_SHUTDOWN_MS_ENV];
  if (raw === undefined || raw === "") {
    return DEFAULT_BROKER_IDLE_SHUTDOWN_MS;
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1000) {
    throw new Error(`${BROKER_IDLE_SHUTDOWN_MS_ENV} must be an integer number of milliseconds >= 1000`);
  }
  return value;
}

export function getIntercomScopeId(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const scopeId = envRenamed(INTERCOM_SCOPE_ID_ENV, LEGACY_INTERCOM_SCOPE_ID_ENV, env);
  return scopeId ? scopeId : undefined;
}

/** Sets this process's broker routing scope. Children launched afterwards inherit it. */
export function setIntercomScopeId(scopeId: string | undefined): void {
  // The legacy name goes too: the reader falls back to it whenever the new one is
  // absent, so a value set before the rename would outlive a deliberate pool switch.
  delete process.env[LEGACY_INTERCOM_SCOPE_ID_ENV];
  if (scopeId) process.env[INTERCOM_SCOPE_ID_ENV] = scopeId;
  else delete process.env[INTERCOM_SCOPE_ID_ENV];
}

export type InboundTriggerPolicy = "always" | "replies" | "never";
export type BusyDeliveryPolicy = "steer" | "human-first";

export interface CrossMachineConfig {
  /** Name peers use for this host in their Herdr saved-machine lists. */
  machineName: string;
  /** Command invoked through SSH on remote machines. */
  remoteCommand: string;
}

export type ProjectPlacement = "pane" | "space";

/** How the intercom tool reaches the model: declared, or deferred for codemode scripts. */
export type ToolExposure = "direct" | "deferred";

export interface HerdrConfig {
  /** Herdr app: where a project pane opens for a folder outside the caller's space. */
  projectPlacement: ProjectPlacement;
}

export interface IntercomConfig {
  /** Broker command used to spawn the broker process (e.g. "npx" or "bun") */
  brokerCommand: string;

  /** Arguments passed to the broker command before the broker script path */
  brokerArgs: string[];

  /** Require confirmation before non-reply sends from interactive sessions */
  confirmSend: boolean;

  /** Controls whether inbound broker messages may automatically trigger a model turn */
  inboundTrigger: InboundTriggerPolicy;

  /** Delivery priority for peers arriving during interactive agent runs */
  busyDelivery: BusyDeliveryPolicy;

  /** Optional custom status suffix shown after automatic lifecycle status */
  status?: string;

  /** Optional stable intercom session ID for restart-stable addressing */
  stableId?: string;
  
  /** Enable/disable intercom (default: true) */
  enabled: boolean;
  
  /** Show reply hint in incoming messages (default: true) */
  replyHint: boolean;

  /**
   * Register the intercom tool without declaring it, so it costs no prompt space and is
   * called from codemode scripts instead (default: direct).
   */
  toolExposure: ToolExposure;

  /** Cross-machine discovery and SSH relay settings. */
  crossMachine: CrossMachineConfig;

  herdr: HerdrConfig;

  /**
   * What each peer may do to this node, by exact name.
   *
   * A peer that is not listed is `read` -- no interruption. The list is explicit and
   * keyed by name, with no wildcards: a list that can be generalized generalizes
   * itself, and the default has to fail closed.
   */
  peerLevels: PeerLevelEntry[];
}

export function getConfigPath(intercomDir: string = getIntercomDirPath()): string {
  return join(intercomDir, "config.json");
}

const defaults: IntercomConfig = {
  brokerCommand: "npx",
  brokerArgs: ["--no-install", "tsx"],
  confirmSend: false,
  inboundTrigger: "always",
  busyDelivery: "steer",
  enabled: true,
  replyHint: true,
  toolExposure: "direct",
  peerLevels: [],
  crossMachine: {
    machineName: defaultMachineName(hostname()),
    remoteCommand: "pi-intercom",
  },
  herdr: { projectPlacement: "pane" },
};

export function loadConfig(): IntercomConfig {
  const configPath = getConfigPath();
  if (!existsSync(configPath)) {
    return { ...defaults, crossMachine: { ...defaults.crossMachine }, herdr: { ...defaults.herdr } };
  }
  
  try {
    const raw = readFileSync(configPath, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Config must be a JSON object");
    }

    const parsedConfig = parsed as Record<string, unknown>;
    const config: IntercomConfig = {
      ...defaults,
      crossMachine: { ...defaults.crossMachine },
      herdr: { ...defaults.herdr },
    };

    if (Object.hasOwn(parsedConfig, "brokerCommand")) {
      if (typeof parsedConfig.brokerCommand !== "string") {
        throw new Error(`"brokerCommand" must be a string`);
      }
      const brokerCommand = parsedConfig.brokerCommand.trim();
      if (!brokerCommand) {
        throw new Error(`"brokerCommand" must not be empty`);
      }
      config.brokerCommand = brokerCommand;
    }

    if (Object.hasOwn(parsedConfig, "brokerArgs")) {
      if (!Array.isArray(parsedConfig.brokerArgs)) {
        throw new Error(`"brokerArgs" must be an array`);
      }
      const brokerArgs: string[] = [];
      for (const arg of parsedConfig.brokerArgs) {
        if (typeof arg !== "string") {
          throw new Error(`"brokerArgs" items must be strings`);
        }
        brokerArgs.push(arg);
      }
      config.brokerArgs = brokerArgs;
    }

    if (Object.hasOwn(parsedConfig, "confirmSend")) {
      if (typeof parsedConfig.confirmSend !== "boolean") {
        throw new Error(`"confirmSend" must be a boolean`);
      }
      config.confirmSend = parsedConfig.confirmSend;
    }

    if (Object.hasOwn(parsedConfig, "enabled")) {
      if (typeof parsedConfig.enabled !== "boolean") {
        throw new Error(`"enabled" must be a boolean`);
      }
      config.enabled = parsedConfig.enabled;
    }

    if (Object.hasOwn(parsedConfig, "inboundTrigger")) {
      if (
        parsedConfig.inboundTrigger !== "always"
        && parsedConfig.inboundTrigger !== "replies"
        && parsedConfig.inboundTrigger !== "never"
      ) {
        throw new Error(`"inboundTrigger" must be "always", "replies", or "never"`);
      }
      config.inboundTrigger = parsedConfig.inboundTrigger;
    }

    if (Object.hasOwn(parsedConfig, "busyDelivery")) {
      if (parsedConfig.busyDelivery !== "steer" && parsedConfig.busyDelivery !== "human-first") {
        throw new Error(`"busyDelivery" must be "steer" or "human-first"`);
      }
      config.busyDelivery = parsedConfig.busyDelivery;
    }

    if (Object.hasOwn(parsedConfig, "replyHint")) {
      if (typeof parsedConfig.replyHint !== "boolean") {
        throw new Error(`"replyHint" must be a boolean`);
      }
      config.replyHint = parsedConfig.replyHint;
    }

    if (Object.hasOwn(parsedConfig, "toolExposure")) {
      if (parsedConfig.toolExposure !== "direct" && parsedConfig.toolExposure !== "deferred") {
        throw new Error(`"toolExposure" must be "direct" or "deferred"`);
      }
      config.toolExposure = parsedConfig.toolExposure;
    }

    if (Object.hasOwn(parsedConfig, "status")) {
      if (typeof parsedConfig.status !== "string") {
        throw new Error(`"status" must be a string`);
      }
      config.status = parsedConfig.status;
    }

    if (Object.hasOwn(parsedConfig, "stableId")) {
      if (typeof parsedConfig.stableId !== "string") {
        throw new Error(`"stableId" must be a string`);
      }
      const stableId = parsedConfig.stableId.trim();
      if (!stableId) {
        throw new Error(`"stableId" must not be empty`);
      }
      config.stableId = stableId;
    }

    if (Object.hasOwn(parsedConfig, "crossMachine")) {
      const value = parsedConfig.crossMachine;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`"crossMachine" must be an object`);
      }
      const crossMachine = value as Record<string, unknown>;
      if (Object.hasOwn(crossMachine, "machineName")) {
        if (typeof crossMachine.machineName !== "string" || !crossMachine.machineName.trim()) {
          throw new Error(`"crossMachine.machineName" must be a non-empty string`);
        }
        config.crossMachine.machineName = crossMachine.machineName.trim();
      }
      if (Object.hasOwn(crossMachine, "remoteCommand")) {
        if (typeof crossMachine.remoteCommand !== "string" || !crossMachine.remoteCommand.trim()) {
          throw new Error(`"crossMachine.remoteCommand" must be a non-empty string`);
        }
        config.crossMachine.remoteCommand = crossMachine.remoteCommand.trim();
      }
    }

    if (Object.hasOwn(parsedConfig, "peerLevels")) {
      // `readPeerLevels` drops anything unusable, which falls the peer back to `read`.
      // Throwing here would refuse to start over one bad line; dropping grants nothing
      // stronger than the entry asked for, which is the safe direction.
      config.peerLevels = readPeerLevels(parsedConfig.peerLevels);
    }

    if (Object.hasOwn(parsedConfig, "herdr")) {
      const value = parsedConfig.herdr;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`"herdr" must be an object`);
      }
      const herdr = value as Record<string, unknown>;
      if (Object.hasOwn(herdr, "projectPlacement")) {
        if (herdr.projectPlacement !== "pane" && herdr.projectPlacement !== "space") {
          throw new Error(`"herdr.projectPlacement" must be "pane" or "space"`);
        }
        config.herdr.projectPlacement = herdr.projectPlacement;
      }
    }

    return config;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load intercom config at ${configPath}: ${message}`, { cause: error });
  }
}
